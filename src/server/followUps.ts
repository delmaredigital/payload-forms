import { commitTransaction, initTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { isRecord, readAnswers, ruleHolds, writeEmail, type AnsweredQuestion, type Answers, type Evaluation, type FileAnswer, type FollowUp, type FormDefinition } from '../core/index.js'
import { own } from '../core/util.js'
import type { FormAction } from './actions.js'
import { isEncrypted } from './encrypt.js'
import { latestVersion, type VersionDoc } from './live.js'
import { claim, CLAIM_MINUTES } from './locks.js'
import { PlainError, withoutAnswers } from './log.js'
import type { FormsContext } from './options.js'

type Id = number | string
export interface DeliveryDoc {
  id: Id
  form: Id
  response: Id
  /** What to do, copied when the response came in, so a later change to the form can't alter it. */
  followUp: FollowUp
  /** `sending` counts only until `nextAttemptAt`. After that, whoever was at it has stopped. */
  status: 'waiting' | 'sending' | 'sent' | 'failed'
  attempts: number
  tries: number
  nextAttemptAt?: string | null
}

/** Minutes until the next try. After the last one, someone has to press "Try again". */
const WAIT = [1, 5, 30, 120, 720]
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

/** Writes down what has to happen for a response. Call it in the transaction that stores the response. */
export async function planFollowUps({ slugs }: FormsContext, req: PayloadRequest, args: { form: Id; response: Id; followUps: unknown; seen: Evaluation }): Promise<Id[]> {
  const followUps = (Array.isArray(args.followUps) ? args.followUps : []) as FollowUp[]
  const ids: Id[] = []
  for (const followUp of followUps) {
    if (!isRecord(followUp) || !ruleHolds(followUp.when, args.seen)) continue
    // Someone who left their address empty can't get an email.
    if (followUp.type === 'email' && 'question' in followUp.to && args.seen.answers[followUp.to.question] === undefined) continue
    const doc = await req.payload.create({
      collection: slugs.deliveries, depth: 0, req,
      data: { form: args.form, response: args.response, followUp, status: 'waiting', attempts: 0, tries: 0, nextAttemptAt: inMinutes(2) } as never,
      // Tried right after the reply. Only if that never happens do others pick it up.
      // Nobody may create deliveries directly.
      overrideAccess: true,
    })
    ids.push((doc as { id: Id }).id)
  }
  return ids
}

/** Does what a delivery says, and writes down how it went. Never throws. */
export async function deliver(context: FormsContext, payload: Payload, id: Id, { again = false }: { /** Someone asked for it, also after it had failed for good. */ again?: boolean } = {}): Promise<DeliveryDoc['status'] | undefined> {
  const { slugs } = context
  // Deliveries run without a signed-in user. Everything here is limited to this one delivery.
  const full = { depth: 0, overrideAccess: true } as const
  const update = (data: Partial<DeliveryDoc> & Record<string, unknown>, req?: PayloadRequest) => payload.update({ collection: slugs.deliveries, id, data: data as never, ...full, ...(req && { req }) })
  let attempt = 0
  let turn: number | undefined
  const typed: string[] = []
  const read = async () => (await payload.findByID({ collection: slugs.deliveries, id, disableErrors: true, ...full })) as unknown as DeliveryDoc | null
  const mine = async () => (await read())?.tries === turn
  try {
    const delivery = await read()
    if (!delivery || delivery.status === 'sent' || (delivery.status === 'failed' && !again)) return delivery?.status
    if (delivery.status === 'sending' && Date.parse(delivery.nextAttemptAt ?? '') > Date.now()) return 'sending'
    if (!again && delivery.attempts > WAIT.length) {
      // It never got as far as failing, for example because the server ran out of memory each time.
      await update({ status: 'failed', error: 'It stopped halfway every time.', nextAttemptAt: null })
      return 'failed'
    }
    const next = (delivery.tries ?? 0) + 1
    // Another server may have read the same state. Each try can be claimed once.
    if (!(await claim(payload, slugs.locks, `delivery:${id}:${next}`))) return 'sending'
    turn = next
    attempt = again ? 1 : delivery.attempts + 1
    await update({ status: 'sending', attempts: attempt, tries: turn, nextAttemptAt: inMinutes(CLAIM_MINUTES) })

    const { followUp } = delivery
    const action = followUp.type === 'action' ? context.options.followUps?.actions?.find(({ name }) => name === followUp.action) : undefined
    // Payload fills in the rest. Its own function for this has another name in version 4.
    const req = { payload, context: {}, headers: new Headers(), query: {}, user: null } as unknown as PayloadRequest
    const transaction = Boolean(action?.transaction) && await initTransaction(req)
    try {
      const result = await run(context, payload, delivery, { attempt, typed, action, req })
      if (transaction || await mine()) await update({ status: 'sent', error: null, nextAttemptAt: null, finishedAt: new Date().toISOString(), record: result?.record ?? null }, transaction ? req : undefined)
      if (transaction) await commitTransaction(req)
    } catch (error) {
      if (transaction) await killTransaction(req)
      throw error
    }
    return 'sent'
  } catch (error) {
    // Nothing was tried, or someone else took over after this try ran too long.
    if (turn === undefined || !(await mine().catch(() => false))) return
    const wait = WAIT[attempt - 1]
    const message = withoutAnswers(error, typed, Boolean(context.options.responses?.encrypt))
    payload.logger.error({ msg: `[payload-forms] follow-up ${id} did not work (try ${attempt}): ${message}` })
    const status = wait === undefined ? 'failed' : 'waiting'
    await update({ status, error: message.slice(0, 500), nextAttemptAt: wait === undefined ? null : inMinutes(wait) }).catch(() => { /* The claim runs out by itself. */ })
    return status
  }
}

async function run(context: FormsContext, payload: Payload, { id, form: formId, response: responseId, followUp }: DeliveryDoc, { attempt, typed, action, req }: { attempt: number; typed: string[]; action: FormAction | undefined; req: PayloadRequest }) {
  const { slugs, types, options } = context
  const full = { depth: 0, overrideAccess: true } as const
  const response = (await payload.findByID({ collection: slugs.responses, id: responseId, ...full })) as unknown as { id: Id; createdAt: string; version: Id; answers: Answers; locale?: string | null }
  const [version, form] = await Promise.all([
    payload.findByID({ collection: slugs.versions, id: response.version, ...full }) as unknown as Promise<{ definition: FormDefinition }>,
    payload.findByID({ collection: slugs.forms, id: formId, draft: false, ...full }) as unknown as Promise<{ id: Id; title: string }>,
  ])
  const locale = response.locale ?? undefined
  if (isEncrypted(response.answers)) throw new PlainError('The answers can’t be read with the current key.')
  const answers = isRecord(response.answers) ? response.answers : {}
  const questions = readAnswers(version.definition, answers, types, locale)
  // Kept for the caller, which must not write any of it into an error message.
  const remember = (value: unknown): void => { if (typeof value === 'string') typed.push(value); else if (typeof value === 'object' && value) Object.values(value).forEach(remember) }
  questions.forEach(({ answer, text }) => { remember(answer); remember(text) })

  if (followUp.type === 'email') {
    const toVisitor = 'question' in followUp.to
    const to = 'question' in followUp.to ? own(answers, followUp.to.question) : followUp.to.addresses
    if (typeof to !== 'string' && !Array.isArray(to)) throw new PlainError('There is no address to send this to.')
    const replyTo = followUp.replyTo && own(answers, followUp.replyTo)
    const content = writeEmail(followUp, questions, { locale: toVisitor ? locale : undefined, toVisitor })
    await payload.sendEmail({ to, ...content, ...(typeof replyTo === 'string' && { replyTo }), ...(options.followUps?.from && { from: options.followUps.from }) })
    return
  }
  if (!action) throw new PlainError('This site no longer offers this action.')
  const inputs = Object.fromEntries((action.inputs ?? []).flatMap(({ name }) => {
    const source = questions.find((question) => question.id === own(followUp.inputs ?? {}, name))
    return source ? [[name, plainValue(source, version.definition, locale)]] : []
  }))
  return action.run({
    payload, req, form: { id: form.id, title: form.title }, inputs, delivery: { id, attempt },
    response: { id: response.id, createdAt: response.createdAt, locale, answers, questions },
  })

  /** Choices mean something only inside the form, so other collections get their text. */
  function plainValue(source: AnsweredQuestion, definition: FormDefinition, locale?: string): unknown {
    const kind = types.get(source.type)?.kind
    if (kind === 'choice') return source.text
    // Ready for a relationship to the files.
    if (source.type === 'file') return (source.answer as FileAnswer[]).map(({ id }) => id)
    if (kind !== 'choices') return source.answer
    return (source.answer as string[]).map((choice) => readAnswers(definition, { [source.id]: [choice] }, types, locale)[0]!.text)
  }
}

/** Runs what is due, oldest first. */
export async function deliverDue(context: FormsContext, payload: Payload, limit: number): Promise<{ sent: number; failed: number }> {
  const { docs } = await payload.find({
    collection: context.slugs.deliveries, depth: 0, limit, pagination: false, sort: 'nextAttemptAt', overrideAccess: true,
    where: { and: [{ status: { in: ['waiting', 'sending'] } }, { nextAttemptAt: { less_than_equal: new Date().toISOString() } }] },
  })
  const count = { sent: 0, failed: 0 }
  for (const { id } of docs as { id: Id }[]) count[(await deliver(context, payload, id)) === 'sent' ? 'sent' : 'failed']++
  return count
}

/** Deletes responses that are older than their form keeps them. */
export async function deleteExpired(context: FormsContext, payload: Payload, only?: Id): Promise<number> {
  const { slugs } = context
  // What was published counts, also for a form that is offline now. A draft must never delete anything.
  const { docs } = await payload.find({
    collection: slugs.versions, depth: 0, pagination: false, overrideAccess: true, select: { form: true, keepDays: true },
    where: { and: [{ keepDays: { greater_than: 0 } }, { form: { exists: true } }, ...(only === undefined ? [] : [{ form: { equals: only } }])] },
  })
  let deleted = 0
  for (const { id: version, form: id, keepDays } of docs as unknown as (VersionDoc & { form: Id; keepDays: number })[]) {
    if ((await latestVersion(context, payload, id))?.id !== version) continue
    const result = await payload.delete({
      collection: slugs.responses, depth: 0, overrideAccess: true,
      where: { and: [{ form: { equals: id } }, { createdAt: { less_than: new Date(Date.now() - keepDays * 86_400_000).toISOString() } }] },
    })
    deleted += result.docs.length
  }
  return deleted
}
