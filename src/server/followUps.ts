import { randomInt } from 'node:crypto'
import { commitTransaction, initTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { answersIn, extensionOf, hideAnswers, isOwed, isRecord, misfits, missingTypes, outdated, readAnswers, ruleHolds, withChosen, writeEmail, type Chosen, type AnsweredQuestion, type Answers, type Evaluation, type FileAnswer, type FollowUp, type FormDefinition } from '../core/index.js'
import { own } from '../core/util.js'
import type { FormAction } from './actions.js'
import { emailWords, type EmailWord } from './emailWords.js'
import { isEncrypted } from './encrypt.js'
import { newId } from './ids.js'
import { followUpsOf, latestVersion, type VersionDoc } from './live.js'
import { PlainError, withoutAnswers } from './log.js'
import { alone, canStartOver } from './mongo.js'
import type { FormInfo, FormsContext } from './options.js'
import { paymentInWords, sayPayment, type PaymentDoc } from './payments.js'
import type { Booking } from './places.js'
import { restrictedIn } from './restricted.js'
import { updateIf } from './updateIf.js'
import { keepSettings, readSettings } from './versions.js'

type Id = number | string
export interface DeliveryDoc {
  /** Stays the same for every try, and is never used for another delivery. */
  id: string
  form: Id
  response: Id
  /** What to do, copied when the response came in, so a later change to the form can't alter it. */
  followUp: FollowUp
  /** What the extension behind it kept on the form at that moment, for the same reason. See `KeptSettings`. */
  settings?: unknown
  /** `sending` counts only until `nextAttemptAt`. After that, whoever was at it has stopped. */
  status: 'waiting' | 'sending' | 'sent' | 'failed'
  attempts: number
  tries: number
  nextAttemptAt?: string | null
}

/** Minutes until the next try. After the last one, someone has to press "Try again". */
const WAIT = [1, 5, 30, 120, 720]
/** While a delivery is being worked on, no other server picks it up. */
const CLAIM_MINUTES = 10
/** How often a transaction is started for one try. */
const STARTS = 5
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

export interface PlannedFollowUp { id: string; followUp: FollowUp; settings?: unknown }
/** What has to happen for a response: what an editor added, and what extensions did. */
export function planFollowUps(version: Pick<VersionDoc, 'followUps' | 'automatic' | 'extensions'>, seen: Evaluation): PlannedFollowUp[] {
  return (followUpsOf(version) as FollowUp[]).filter((followUp) => {
    if (!isRecord(followUp) || !ruleHolds(followUp.when, seen)) return false
    // Someone who left their address empty can't get an email.
    return !(followUp.type === 'email' && 'question' in followUp.to && seen.answers[followUp.to.question] === undefined)
  }).map((followUp) => {
    // Kept with its version, so that a retry after an update of the extension still understands it.
    const extension = followUp.type === 'action' ? extensionOf(followUp.action) : undefined
    const settings = extension && keepSettings(version.extensions, extension)
    return { id: newId(), followUp, ...(settings && { settings }) }
  })
}

/** Writes the plan down, and may be repeated. Returns the ids of the deliveries. */
export async function writeFollowUps({ slugs }: FormsContext, payload: Payload, { form, response, planned, wait = 2 }: { form: Id; response: Id; planned: PlannedFollowUp[]; /** When others may pick them up, in minutes. */ wait?: number }, req?: PayloadRequest): Promise<Id[]> {
  // Nobody may write deliveries directly.
  const full = { collection: slugs.deliveries, depth: 0, overrideAccess: true, req, ...alone(payload) } as const
  for (const { id, followUp, settings = null } of planned) {
    const exists = async () => (await payload.count({ collection: slugs.deliveries, where: { id: { equals: id } }, overrideAccess: true, req })).totalDocs > 0
    if (await exists()) continue
    try {
      // Tried right after the reply. Only if that never happens do others pick it up.
      await payload.create({ ...full, data: { id, form, response, followUp, settings, status: 'waiting', attempts: 0, tries: 0, nextAttemptAt: inMinutes(wait) } as never })
    } catch (error) {
      // Two requests can write the same plan. The id lets one through.
      if (req || !(await exists())) throw error
    }
  }
  return planned.map(({ id }) => id)
}

const LOGS_ONLY = Symbol.for('@delmaredigital/payload-forms/logs-only')
/**
 * Without an email adapter, Payload only logs that there was an email, and nobody gets it. Unless the site puts its own
 * `sendEmail` there. On globalThis for the same reason as the contexts in plugin.ts.
 */
const logsOnly = ((globalThis as { [LOGS_ONLY]?: WeakMap<Payload, Payload['sendEmail']> })[LOGS_ONLY] ??= new WeakMap())
export function noteEmails(payload: Payload): void {
  if (payload.email?.name === 'console') logsOnly.set(payload, payload.sendEmail)
}

/** Does what a delivery says, and writes down how it went. Never throws. */
export async function deliver(context: FormsContext, payload: Payload, id: Id, { again = false }: { /** Someone asked for it, also after it had failed for good. */ again?: boolean } = {}): Promise<DeliveryDoc['status'] | undefined> {
  const { slugs } = context
  let attempt = 0
  let turn: number | undefined
  const typed: string[] = []
  /**
   * Writes only as long as nobody else took over, which can happen when this try is stuck for very long, and only
   * once: a transaction can be complete although its last message got lost.
   */
  const write = (data: Partial<DeliveryDoc> & Record<string, unknown>, req?: PayloadRequest) =>
    updateIf(payload, slugs.deliveries, { and: [{ id: { equals: id } }, { tries: { equals: turn } }, { status: { equals: 'sending' } }] }, data, req)
  try {
    // Deliveries run without a signed-in user. Everything here is limited to this one delivery.
    const delivery = (await payload.findByID({ collection: slugs.deliveries, id, disableErrors: true, depth: 0, showHiddenFields: true, overrideAccess: true })) as unknown as DeliveryDoc | null
    if (!delivery || delivery.status === 'sent' || (delivery.status === 'failed' && !again)) return delivery?.status
    if (delivery.status === 'sending' && Date.parse(delivery.nextAttemptAt ?? '') > Date.now()) return 'sending'
    // Whether it never got as far as failing, for example because the server ran out of memory each time.
    const hopeless = !again && delivery.attempts > WAIT.length
    const next = delivery.tries + 1
    const now = again ? 1 : delivery.attempts + 1
    // Another server may have read the same state. Only one gets this turn.
    const claimed = await updateIf(payload, slugs.deliveries, { and: [{ id: { equals: id } }, { tries: { equals: delivery.tries } }, { status: { equals: delivery.status } }] }, hopeless
      ? { status: 'failed', error: 'It stopped halfway every time.', nextAttemptAt: null, tries: next }
      : { status: 'sending', attempts: now, tries: next, nextAttemptAt: inMinutes(CLAIM_MINUTES) })
    if (!claimed) return 'sending'
    if (hopeless) return 'failed'
    turn = next
    attempt = now

    const { followUp } = delivery
    const action = followUp.type === 'action' ? context.options.followUps?.actions?.find(({ name }) => name === followUp.action) : undefined
    // Payload fills in the rest. Its own function for this has another name in version 4.
    const req = { payload, context: {}, headers: new Headers(), query: {}, user: null } as unknown as PayloadRequest
    for (let start = 1; ; start++) {
      const transaction = Boolean(action?.transaction) && await initTransaction(req)
      try {
        // Also reserves the delivery: whoever wants to take over has to wait for the end of this transaction, and then sees that it's done.
        if (transaction && !(await write({ nextAttemptAt: inMinutes(CLAIM_MINUTES) }, req))) {
          await killTransaction(req)
          return
        }
        const result = await run(context, payload, delivery, { attempt: turn, typed, action, req })
        const mine = await write({ status: 'sent', error: null, nextAttemptAt: null, finishedAt: new Date().toISOString(), record: result?.record ?? null }, transaction ? req : undefined)
        if (transaction) await commitTransaction(req)
        return mine ? 'sent' : undefined
      } catch (error) {
        if (transaction) await killTransaction(req)
        // MongoDB undid all of it, because someone else wrote the same thing in that moment.
        if (!transaction || start === STARTS || !canStartOver(error)) throw error
        await new Promise((done) => setTimeout(done, randomInt(5, 50 * start)))
      }
    }
  } catch (error) {
    if (turn === undefined) return
    const wait = WAIT[attempt - 1]
    const message = withoutAnswers(error, typed, Boolean(context.options.responses?.encrypt))
    payload.logger.error({ msg: `[payload-forms] follow-up ${id} did not work (try ${attempt}): ${message}` })
    const status = wait === undefined ? 'failed' : 'waiting'
    // If even this fails, the turn runs out by itself.
    const mine = await write({ status, error: message.slice(0, 500), nextAttemptAt: wait === undefined ? null : inMinutes(wait) }).catch(() => false)
    return mine ? status : undefined
  }
}

/** How it stands now, not when the email was planned: it can go out much later. Nothing for a form that couldn't be full. */
function placeInWords({ booking, payment }: Pick<PaymentDoc, 'payment'> & { booking?: Booking | null }, say: (word: EmailWord) => string): string | undefined {
  if (!booking) return
  // The inbox says the same.
  if (booking === 'confirmed') return say(isOwed(payment) ? 'Place reserved until paid' : 'Place confirmed')
  return say(booking === 'waiting' ? 'On the waiting list' : 'Place canceled')
}

async function run(context: FormsContext, payload: Payload, { id, form: formId, response: responseId, followUp, settings }: DeliveryDoc, { attempt, typed, action, req }: { attempt: number; typed: string[]; action: FormAction | undefined; req: PayloadRequest }) {
  const { slugs, types, options } = context
  // In the transaction, if there is one: another connection may not be free.
  const full = { depth: 0, overrideAccess: true, req } as const
  const response = (await payload.findByID({ collection: slugs.responses, id: responseId, ...full, ...(options.payments && { showHiddenFields: true }) })) as unknown as PaymentDoc & { createdAt: string; booking?: Booking | null; answers: Answers; chosen?: unknown; restricted?: string[] | null }
  // One after the other: MongoDB doesn't support more at once in a transaction.
  const stored = await payload.findByID({ collection: slugs.versions, id: response.version, ...full }) as unknown as { definition: FormDefinition }
  // With the choices from a collection as this person saw them.
  const version = { definition: withChosen(stored.definition, response.chosen) }
  const chosen = isRecord(response.chosen) ? response.chosen as Chosen : {}
  const form = await payload.findByID({ collection: slugs.forms, id: formId, draft: false, ...full }) as unknown as { id: Id; title: string }
  const info: FormInfo = { id: form.id, title: form.title, doc: form }
  const locale = response.locale ?? undefined
  if (isEncrypted(response.answers)) throw new PlainError('The answers can’t be read with the current key.')
  const given = isRecord(response.answers) ? response.answers : {}
  // Visitors get an email in their language, everyone else in the site's own. Databases don't keep the languages of a text in order.
  const { localization } = payload.config
  const emailLocale = (followUp.type === 'email' && 'question' in followUp.to ? locale : undefined) ?? (localization ? localization.defaultLocale : undefined)
  // An email needs only the answers it mentions. An action gets them all.
  const used = followUp.type === 'email' ? answersIn(followUp, emailLocale) : 'all'
  const answers = used === 'all' ? given : Object.fromEntries(Object.entries(given).filter(([id]) => used.has(id)))
  const answered: FormDefinition = { pages: version.definition.pages.map((page) => ({ ...page, questions: page.questions.filter(({ id }) => Object.hasOwn(answers, id)) })) }
  const owners = new Set(answered.pages.flatMap(({ questions }) => questions.map(({ type }) => extensionOf(type))))
  // It could otherwise do something with settings or answers it misreads.
  const old = outdated((options.extensions ?? []).filter(({ name }) => followUp.type === 'action' || owners.has(name)), version.definition, undefined)
  if (old.length) throw new PlainError(`What these extensions keep in this form is from another version: ${old.join(', ')}.`)
  // Also what was restricted only after the visitor opened the form.
  const restricted = [...new Set([...restrictedIn(version.definition), ...(response.restricted ?? [])])]
  // Without its type, an answer can't be told from what it means inside the form, such as the id of a choice.
  const gone = missingTypes(answered, types)
  if (gone.length) throw new PlainError(`This site no longer has these question types: ${gone.join(', ')}.`)
  const wrong = misfits(answered, types, context.custom)
  if (wrong.length) throw new PlainError(`The settings of these questions are no longer valid: ${wrong.join(', ')}.`)
  // Without the visitor's language, an email uses the site's. Actions get what they always got.
  const answersLocale = followUp.type === 'email' ? locale ?? emailLocale : locale
  // In the language of their question. Actions get the same words everywhere, because a receiver may compare them.
  const yesNo = (language?: string) => { const say = emailWords(payload, language); return [say('Yes'), say('No')] as const }
  const questions = readAnswers(version.definition, answers, types, answersLocale, followUp.type === 'email' ? yesNo : undefined).map((question) => ({ ...question, ...(Object.hasOwn(chosen, question.id) && { chosen: chosen[question.id]! }), ...(restricted.includes(question.id) && { restricted: true as const }) }))
  // Kept for the caller, which must not write any of it into an error message.
  const remember = (value: unknown): void => { if (typeof value === 'string') typed.push(value); else if (typeof value === 'object' && value) Object.values(value).forEach(remember) }
  questions.forEach(({ answer, text, chosen: picked = {} }) => {
    remember(answer); remember(text)
    // The other languages too, and the document behind it.
    for (const { label, document, choice } of Object.values(picked)) { remember(label); remember(String(document.value)); if (choice !== undefined) remember(String(choice)) }
  })

  if (followUp.type === 'email') {
    const toVisitor = 'question' in followUp.to
    const to = 'question' in followUp.to ? own(answers, followUp.to.question) : followUp.to.addresses
    if (typeof to !== 'string' && !Array.isArray(to)) throw new PlainError('There is no address to send this to.')
    const replyTo = followUp.replyTo && !restricted.includes(followUp.replyTo) && own(answers, followUp.replyTo)
    const content = writeEmail(followUp, hideAnswers(version.definition, questions, restricted, answersLocale), { locale: emailLocale, toVisitor, payment: paymentInWords(context, payload, response, emailLocale), place: (language) => placeInWords(response, emailWords(payload, language, locale)) })
    const { from: sender } = options.followUps ?? {}
    const from = typeof sender === 'function' ? await sender({ payload, form: info }) : sender
    if (logsOnly.get(payload) === payload.sendEmail) throw new PlainError('This site can’t send emails yet. Add an email adapter to the Payload config.')
    await payload.sendEmail({ to, ...content, ...(typeof replyTo === 'string' && { replyTo }), ...(from && { from }) })
    return
  }
  if (!action) throw new PlainError('This site no longer offers this action.')
  const sources = Object.fromEntries((action.inputs ?? []).flatMap(({ name }) => {
    const source = questions.find((question) => question.id === own(followUp.inputs ?? {}, name))
    return source ? [[name, source]] : []
  }))
  const inputs = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, plainValue(source, version.definition, locale)]))
  const extension = extensionOf(action.name)
  const kept = readSettings(options.extensions?.find(({ name }) => name === extension), settings)
  return action.run({
    payload, req, form: info, inputs, sources, settings: kept, delivery: { id, attempt },
    response: { id: response.id, createdAt: response.createdAt, locale, answers, questions, ...sayPayment(response) },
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
  for (const { id: version, form: id } of docs as unknown as (VersionDoc & { form: Id })[]) {
    const days = async () => {
      const latest = await latestVersion(context, payload, id)
      return latest?.id === version ? latest.keepDays : undefined
    }
    for (;;) {
      const keep = await days()
      if (!keep) break
      const old = await payload.find({
        collection: slugs.responses, depth: 0, limit: 50, pagination: false, select: {}, overrideAccess: true,
        where: { and: [{ form: { equals: id } }, { createdAt: { less_than: new Date(Date.now() - keep * 86_400_000).toISOString() } },
          // The money needs something to belong to. It takes two weeks at most.
          ...(context.options.payments ? [{ or: [{ payment: { exists: false } }, { payment: { not_equals: 'processing' } }] }] : [])] },
      })
      if (!old.docs.length) break
      // Asked again right before each batch: someone may just have published that responses are kept.
      if (await days() !== keep) continue
      const result = await payload.delete({ collection: slugs.responses, depth: 0, overrideAccess: true, ...alone(payload), where: { id: { in: old.docs.map((doc) => (doc as { id: Id }).id) } } })
      deleted += result.docs.length
      // What can't be deleted now would come back forever.
      if (result.errors.length) break
    }
  }
  return deleted
}
