import { commitTransaction, headersWithCors, initTransaction, killTransaction, type Endpoint, type Payload, type PayloadRequest, type Where } from 'payload'
import { canBeFull, checkAnswers, checkFile, checksOf, evaluateForm, extensionData, fileType, FORM_POOL, getSteps, misfits, missingTypes, outdated, placeLimits, placesFor, poolOf, readAnswers, readStages, openBehindPrice, paymentDue, PAYMENT_STATES, priceBasis, ruleHolds, sayStage, validateDefinition, validateFollowUps, sourcedQuestions, withChosen, type AnswerError, type Choice, type Evaluation, type FileSettings, type FormDefinition } from '../core/index.js'
import { isRecord, own } from '../core/util.js'
import { findFor, findLive, followUpsOf, forVisitors, latestVersion, toId, toIdOf, type FormLookup, type VersionDoc, offeredBy, offeredTo, withChoices } from './live.js'
import type { FormInfo, FormsContext, OfferedChoices, SaveArgs, VerifyArgs } from './options.js'
import { art } from './art.js'
import { createDraftEndpoint } from './drafts.js'
import { changeBooking } from './bookings.js'
import { columns, heading, responseRow, row } from './csv.js'
import { addCounts, isCounted } from './counts.js'
import { deleteExpired, deliver, deliverDue, planFollowUps } from './followUps.js'
import { readBytes, readJson, reply } from './http.js'
import { contentFits, deleteAbandonedFiles, findFiles, maxFileBytes, storeFile, tooManyWaiting } from './files.js'
import { createInsightsEndpoints } from './insights.js'
import { PlainError, safeMessage } from './log.js'
import { newId } from './ids.js'
import { finishDeletions } from './deletions.js'
import { alone, startSteps } from './mongo.js'
import { belongsTo, checkPayment, clearRefused, keepOrphan, noteRefused, pay, PAYMENT_LABELS, paymentStatus, payingLink, readToken, readyFor, RETURN, returnPage, sayNotReady, settleOverdue, settlePayment, startPayment, stopPaying, tokenOf, warningsFor, type PaymentStatus, type Startable } from './payments.js'
import { mayReadLike } from './access.js'
import { ask } from './payloads.js'
import { goneIn, pickedIn } from './chosen.js'
import { mayChange, offersIn } from './sources.js'
import { openRegister, placesNow, type Booking, type Full, type Takes } from './places.js'
import { cancel, complete, digestOf, findStarted, lookAgain, settleStarted, type Completed, type StartedResponse, type Todo } from './responses.js'
import { createMemoryStore } from './rateLimit.js'
import { inTurn } from './turns.js'
import { assertTogether, forSaving, savesTogether, Starts } from './together.js'
import { restrictedIn, withResults } from './restricted.js'
import { planAutomatic } from './extensions.js'
import { upgradeDefinition, upgradeSettings } from './versions.js'

export type SubmitErrorCode =
  | 'badRequest' | 'tooLarge' | 'tooManyRequests' | 'notFound' | 'notAllowed'
  | 'closed' | 'full' | 'formChanged' | 'keyUsed' | 'badFile' | 'invalidAnswers' | 'verificationFailed' | 'unavailable'

/** The reply to a file. `file` stands for it when the form is sent. */
export type UploadResult = { ok: true; file: string } | { ok: false; error: SubmitErrorCode; /** For `badFile`. */ problem?: AnswerError }

export type SubmitResult =
  | { ok: true; /** Only for forms that can be full. */ booking?: 'confirmed' | 'waiting'; /** Only when there is something to pay. */ payment?: PaymentToMake }
  | { ok: false; error: SubmitErrorCode; /** By question id, for `invalidAnswers`. For `formChanged`, the questions whose choice is gone (`choiceGone`) or is called something else now (`choiceChanged`). */ answers?: Record<string, AnswerError> }

/** How a payment stands, and what lets the visitor ask again. */
export type PaymentToMake = PaymentStatus & { token: string }
/** The reply when a visitor asks about their payment. */
export type PaymentResult = { ok: true; payment: PaymentStatus } | { ok: false; error: SubmitErrorCode }

const STATUS: Record<SubmitErrorCode, number> = {
  badRequest: 400, tooLarge: 413, tooManyRequests: 429, notFound: 404, notAllowed: 403,
  closed: 410, full: 409, formChanged: 409, keyUsed: 409, invalidAnswers: 422, badFile: 422, verificationFailed: 403, unavailable: 503,
}

export function createEndpoints(context: FormsContext): Endpoint[] {
  const { options, slugs, types } = context
  const { verify, graceMinutes = 60, maxBodyBytes = 262_144 } = options.submissions ?? {}
  const limit = options.submissions?.rateLimit === false ? undefined : {
    max: 30, windowSeconds: 600, store: createMemoryStore(), visitor: visitorAddress(options.submissions?.rateLimit?.proxies ?? 1), ...options.submissions?.rateLimit,
  }
  const mayRespond = options.access?.respond ?? (() => true)
  const actions = options.followUps?.actions ?? []

  const refuse = (req: PayloadRequest, error: SubmitErrorCode, answers?: Record<string, AnswerError>) =>
    reply(req, { ok: false, error, ...(answers && { answers }) } satisfies SubmitResult, STATUS[error])
  const accept = (req: PayloadRequest, booking?: Booking | null, payment?: PaymentToMake) =>
    reply(req, { ok: true, ...((booking === 'confirmed' || booking === 'waiting') && { booking }), ...(payment && { payment }) } satisfies SubmitResult, 200)
  /** Where they pay, for what was just sent. If that can't be found out now, they can still ask for it: the response is stored. */
  const toPay = async (payload: Payload, response: Pick<StartedResponse, 'id' | 'form'>, may: Startable): Promise<PaymentToMake | undefined> => {
    const token = tokenOf(payload, response)
    const status = await pay(context, payload, response.id, may).catch((error: unknown) => {
      payload.logger.error({ msg: `[payload-forms] could not open the payment page for response ${response.id}: ${safeMessage(error)}` })
      return paymentStatus(context, payload, response.id)
    })
    return status && { ...status, token }
  }
  /** Points at the choice that is full, or at the question how many are coming. */
  const refuseFull = (req: PayloadRequest, { places }: FormDefinition, { full, left, never }: Full) => {
    const problem = (pool: string): AnswerError => (!left.get(pool) ? { code: 'choiceFull' } : places?.showLeft && !never ? { code: 'placesLeft', limit: left.get(pool)! } : { code: 'notEnoughPlaces' })
    if (full.includes(FORM_POOL) && (!left.get(FORM_POOL) || !places?.countBy)) return refuse(req, 'full')
    return refuse(req, 'invalidAnswers', Object.fromEntries(full.map((pool) => [pool === FORM_POOL ? places!.countBy! : pool.split(':')[0]!, problem(pool)])))
  }

  const read: Endpoint = {
    path: '/:id/live', method: 'get',
    handler: async (req) => {
      const { live, returned } = await findFor(context, req.payload, req.routeParams?.id, req.query?.[RETURN], req)
      if (!live) return refuse(req, 'notFound')
      if (!(await mayRespond({ req, form: live.form }))) return refuse(req, 'notAllowed')
      // Someone who comes back from paying still sees how that went.
      if (live.closed && !returned) return refuse(req, 'closed')
      return reply(req, forVisitors(context, live, await placesNow(context, req.payload, live.form.id, live.latest)), 200)
    },
  }

  /** Checks answers like the live form does, also for what only happens for some of them. */
  const evaluate = (version: Pick<VersionDoc, 'definition' | 'followUps' | 'automatic'>, input: unknown) => {
    const run = (checks: Record<string, string[]>) => evaluateForm(version.definition, input, types, checkAnswers(checks, options.answerChecks))
    const followUps = followUpsOf(version)
    const always = checksOf(followUps, actions)
    const seen = run(always)
    if (Object.keys(seen.errors).length) return { seen, errors: seen.errors }
    // What only happens for some responses asks for something only of those. The browser wasn't told.
    const late = Object.fromEntries(Object.entries(checksOf(followUps, actions, ({ when }) => when !== undefined && ruleHolds(when, seen)))
      .map(([id, names]) => [id, names.filter((name) => !own(always, id)?.includes(name))] as const).filter(([, names]) => names.length))
    if (!Object.keys(late).length) return { seen, errors: {} }
    // With what the late checks refused of hidden answers left out.
    const both = run(Object.fromEntries([...new Set([...Object.keys(always), ...Object.keys(late)])].map((id) => [id, [...own(always, id) ?? [], ...own(late, id) ?? []]])))
    return { seen: both, errors: both.errors }
  }

  const submit: Endpoint = {
    path: '/:id/submit', method: 'post',
    handler: async (req) => {
      const attempt: { repeated?: () => Promise<Response | undefined> } = {}
      const response = await send(req, attempt)
      // Another copy of this request can have been stored while this one was checked, with the spam check's token used up. Then it worked.
      return response.ok ? response : await attempt.repeated?.() ?? response
    },
  }
  /** Sets `repeated` once a copy of this request can be told from another one. */
  async function send(req: PayloadRequest, attempt: { repeated?: () => Promise<Response | undefined> }): Promise<Response> {
    const { payload } = req
    // Payload reads options from here, such as edits to pictures. Those are not for visitors.
    req.query = {}
    // Browsers ask permission before another site may send JSON, so this also stops plain cross-site form posts.
    if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return refuse(req, 'badRequest')

    // One spelling per form, so "1" and "01" can't be counted separately.
    const id = toId(context, payload, req.routeParams?.id)
    if (id === undefined) return refuse(req, 'notFound')
    const visitor = limit?.visitor(req)
    if (limit && visitor && (await limit.store.hit(`${id}:${visitor}`, limit.windowSeconds * 1000)) > limit.max) {
      return refuse(req, 'tooManyRequests')
    }

    const body = await readJson(req, maxBodyBytes)
    if (body === 'tooLarge') return refuse(req, 'tooLarge')
    if (!isRecord(body) || !Number.isSafeInteger(body.version) || typeof body.key !== 'string' || !/^[\w-]{16,64}$/.test(body.key)) {
      return refuse(req, 'badRequest')
    }
    const { key } = body

    const live = await findLive(context, payload, id, req)
    if (!live) return refuse(req, 'notFound')
    const { form, latest } = live
    if (!(await mayRespond({ req, form }))) return refuse(req, 'notAllowed')

    // A field people never see. Say it worked, so a bot learns nothing.
    if (body.trap) return accept(req)

    const digest = digestOf(context, payload, form.id, key, body.answers)
    /** The reply when this was sent before, for example when the connection dropped during the first reply. */
    const repeated = async (again = false): Promise<Response | undefined> => {
      const started = await findStarted(context, payload, form.id, key)
      if (!started) return
      if (started.digest && started.digest !== digest) return refuse(req, 'keyUsed')
      try {
        // The first request may have stopped halfway, or still be at it.
        const done = await complete(context, payload, started)
        if ('refused' in done) {
          // It can't be accepted anymore. Make room, so the next try can say what is missing.
          // Unless the first request was luckier a moment ago: then it's stored, and that counts.
          if (!(await cancel(context, payload, started.id))) return again ? refuse(req, 'unavailable') : await repeated(true)
          return done.refused === 'full' ? refuseFull(req, latest.definition, done) : refuse(req, 'unavailable')
        }
        if (done.ready.length) await followUp(payload, live, done.ready)
        return accept(req, done.booking, started.payment ? await toPay(payload, started, { mayStart: !live.closed, paused: live.paused, offers: offersIn(latest.definition) }) : undefined)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not complete response ${started.id}: ${safeMessage(error)}` })
        return refuse(req, 'unavailable')
      }
    }
    const before = await repeated()
    if (before) return before
    attempt.repeated = repeated
    if (live.closed) return refuse(req, 'closed')

    const usable = await usableVersion(req, form.id, latest, body.version as number)
    const version = usable && usable !== latest ? await withChoices(context, payload, form, usable).catch(() => undefined) : usable
    if (!version) return refuse(req, 'formChanged')
    // The browser says which version it shows. Nobody may pay an older price that way, or none.
    if (version !== latest && priceBasis(version.definition, types) !== priceBasis(latest.definition, types)) return refuse(req, 'formChanged')

    const { seen, errors: wrong } = evaluate(version, body.answers)
    const gone = goneIn(version.definition, seen, body.answers, types)
    if (gone) return refuse(req, 'formChanged', gone)
    if (Object.keys(wrong).length) return refuse(req, 'invalidAnswers', wrong)
    const saw = pickedIn(version.definition, seen.answers, body.shown)
    if (saw === 'badRequest') return refuse(req, 'badRequest')
    if ('changed' in saw) return refuse(req, 'formChanged', saw.changed)
    // Whoever restricts a question expects that from then on, also from those who still have the form of before.
    const restricted = withResults(version.definition, [...restrictedIn(version.definition), ...restrictedIn(latest.definition)])
    const { answers, files, restricted: hidden, errors } = options.uploads ? await findFiles(context, req, form.id, version.definition, seen.answers, restricted) : { answers: seen.answers, files: [], restricted: undefined, errors: undefined }
    if (errors) return refuse(req, 'invalidAnswers', errors)

    const open = openBehindPrice(version.definition, types)
    if (open.length) {
      payload.logger.error({ msg: `[payload-forms] visitors could choose their own price in form ${form.id} with these questions: ${open.map(({ id }) => id).join(', ')}. It takes no responses until someone publishes it again. Then the builder says what is wrong.` })
      return refuse(req, 'unavailable')
    }
    const due = paymentDue(version.definition, answers)
    const account = due && await readyFor(context, payload, form)
    const page = due && await returnPage(context, req, body.page, form, version.definition)
    // The log says why.
    if (due && ('error' in due || !page || typeof account !== 'object')) return refuse(req, 'unavailable')
    const payment = due && 'amount' in due ? startPayment(due, account as Exclude<typeof account, string | undefined>, page!, latest.definition) : undefined

    // Last, because most services accept a token only once.
    const refused = await check({ req, form, answers, token: typeof body.token === 'string' ? body.token : undefined, sending: 'response' }, latest.extensions)
    if (refused) return refuse(req, refused)

    const locale = toLocale(body.locale)
    const fileQuestions = new Set(version.definition.pages.flatMap(({ questions }) => questions).filter(({ type }) => type === 'file').map(({ id }) => id))
    // The spam check can take a while. Someone may have limited the places since.
    const newest = (await latestVersion(context, payload, form.id) ?? latest).definition
    // Someone restricted it since this form was opened. How full the choice is would tell everyone about the answer, and not counting it would give out more places than there are.
    if (sourcedQuestions(version.definition).some(({ id }) => restricted.includes(id) && own(answers, id) !== undefined)) return refuse(req, 'formChanged')
    const countBy = version.definition.places?.countBy
    if (countBy !== undefined && restricted.includes(countBy) && own(answers, countBy) !== undefined) return refuse(req, 'formChanged')
    // Or restricted something. The answers and files were taken for open ones.
    if (restrictedIn(newest).some((id) => !restricted.includes(id) && own(answers, id) !== undefined)) return refuse(req, 'formChanged')
    // What is on offer now decides.
    const offered = Object.keys(saw.picks).length ? await withChoices(context, payload, form, usable!).catch((error: unknown) => { payload.logger.error({ msg: `[payload-forms] could not look up the choices of form ${form.id}: ${safeMessage(error)}` }) }) : version
    if (!offered) return refuse(req, 'unavailable')
    const picked = pickedIn(offered.definition, answers, body.shown)
    if (picked === 'badRequest') return refuse(req, 'badRequest')
    if ('changed' in picked) return refuse(req, 'formChanged', picked.changed)
    // What was picked from a collection counts from the start: it may get a limit later.
    const { picks: taken, chosen } = picked
    const limited = placeLimits(newest).size > 0 || sourcedQuestions(newest).length > 0 || Object.keys(taken).length > 0
    // By the form they had open. The register looks at the one there is by then. Also without limits, because the form can get some.
    const { amount } = placesFor(version.definition, Object.fromEntries(Object.entries(answers).filter(([id]) => !restricted.includes(id))), types)
    const takes: Takes | undefined = limited || amount > 1 ? { amount, picks: taken } : undefined
    const todo: Todo = { files, ...(hidden && { restricted: hidden }), followUps: planFollowUps(version, seen) }
    const created: StartedResponse = { id: newId(), form: form.id, todo, state: files.length || todo.followUps.length || limited || payment ? 'open' : savesTogether(options) ? null : 'free', ...(payment && { payment: payment.payment, paymentRevision: payment.paymentRevision }) }
    // The response and what has to happen next are stored together, where the database has transactions.
    const starts = new Starts(payload)
    const store = async (): Promise<Response | { done: Exclude<Completed, { refused: unknown }>; day: string }> => {
      // One of them moved to another tenant since. Its places are still counted for the one before.
      if (limited && !(await openRegister(context, payload, form.id, takes))) return refuse(req, 'formChanged')
      let own = false
      try {
        own = savesTogether(options) ? await initTransaction(req) : await startSteps(req)
        if (!own && savesTogether(options)) throw new Error('`save` needs a transaction, and the database started none.')
        const texts = options.responses?.encrypt ? [] : readAnswers(offered.definition, answers, types, locale).filter(({ id, answer }) => !restricted.includes(id) && typeof answer !== 'boolean').map(({ text }) => text)
        const stored = await payload.create({
          collection: slugs.responses, depth: 0,
          data: {
            id: created.id, form: form.id, version: version.id, answers, key, digest, locale, status: 'new', restricted, ...(Object.keys(chosen).length > 0 && { chosen }), ...(takes && { takes }), ...(created.state && { state: created.state, todo }), ...payment,
            ...(texts.length > 0 && { summary: texts.slice(0, 2).join(', ').replace(/\s+/g, ' ').slice(0, 120), search: texts.join('\n').slice(0, 20_000) }),
          } as never,
          // Nobody may create responses directly. This is the checked way in.
          overrideAccess: true, req, ...alone(payload),
        })
        const done = await complete(context, payload, created, own ? { req, final: savesTogether(options) } : {})
        if ('refused' in done) {
          // Full, or someone sent the same file with other answers a moment ago.
          if (own) await killTransaction(req)
          // Another copy of this request may have been luckier.
          else if (!(await cancel(context, payload, created.id))) return await repeated() ?? refuse(req, 'unavailable')
          // The limit can be newer than what this request began with.
          if (done.refused === 'full') return refuseFull(req, ((await latestVersion(context, payload, form.id)) ?? latest).definition, done)
          // Another copy of this request removed it. No answer is wrong, and trying again works.
          if (done.refused === 'canceled') return refuse(req, 'unavailable')
          return refuse(req, 'invalidAnswers', Object.fromEntries(Object.keys(answers).filter((id) => fileQuestions.has(id)).map((id) => [id, { code: 'fileMissing' }])))
        }
        const wrong = await save({ req, form, response: { id: created.id, answers: structuredClone(answers), ...(Object.keys(chosen).length > 0 && { chosen: structuredClone(chosen) }), ...(locale && { locale }), ...((done.booking === 'confirmed' || done.booking === 'waiting') && { booking: done.booking }), ...(payment && { payment: { amount: payment.paymentAmount, currency: payment.paymentCurrency } }) } }, latest.extensions, own, starts)
        if (wrong) {
          // Only with a transaction, so nothing of it stays.
          await killTransaction(req)
          return refuse(req, 'invalidAnswers', wrong)
        }
        if (own) await commitTransaction(req)
        const day = String(stored.createdAt).slice(0, 10)
        if (!done.unfinished) return { done, day }
        const finished = await complete(context, payload, { ...created, state: 'free' })
        if (!('refused' in finished)) return { done: finished, day }
        if (!(await cancel(context, payload, created.id))) return await repeated() ?? refuse(req, 'unavailable')
        return finished.refused === 'full' ? refuseFull(req, ((await latestVersion(context, payload, form.id)) ?? latest).definition, finished) : refuse(req, 'unavailable')
      } catch (error) {
        if (own) await killTransaction(req)
        if (own && await starts.again(error)) {
          // It may have been another copy of this request that was faster.
          return await repeated().catch(() => undefined) ?? store()
        }
        payload.logger.error({ msg: `[payload-forms] could not save a response to form ${form.id}: ${safeMessage(error)}` })
        try {
          if (!own) await cancel(context, payload, created.id)
          // Two copies may have arrived together, and the unique index let one through. Or it was stored after all, and only the answer got lost.
          return await repeated() ?? refuse(req, 'unavailable')
        } catch {
          return refuse(req, 'unavailable')
        }
      }
    }
    const result = await inTurn(payload, store)
    if (result instanceof Response) return result
    const { done, day } = result
    // The visitor doesn't wait long for a number.
    await Promise.race([countSent(payload, live, version, body.counted === true ? seen : undefined, day), new Promise((resolve) => setTimeout(resolve, 1000).unref())])
    const [toMake] = await Promise.all([payment ? toPay(payload, created, { mayStart: true, offers: offersIn(offered.definition) }) : undefined, followUp(payload, live, done.ready)])
    return accept(req, done.booking, toMake)
  }

  /** So that the last page isn't where they stopped, unless their browser never said that they got there. A response counts with or without it. */
  async function countSent(payload: Payload, { form }: NonNullable<FormLookup>, { number, definition }: VersionDoc, seen: Evaluation | undefined, day: string) {
    if (!isCounted(context, form).insights) return
    const last = seen && getSteps(definition, seen).at(-1)?.page.id
    await addCounts(context, payload, form.id, number, ['sent', ...(last ? [`passed:${last}` as const] : [])], day)
      .catch((error: unknown) => payload.logger.error({ msg: `[payload-forms] could not count a response to form ${form.id}: ${safeMessage(error)}` }))
  }

  /** Everything after a response is stored. The visitor waits for it only briefly. */
  async function followUp(payload: Payload, { form, latest: { keepDays } }: NonNullable<FormLookup>, ready: (number | string)[]) {
    if (!ready.length && !keepDays && !options.uploads && !options.payments) return
    await inBackground(payload, async () => {
      for (const id of ready) await deliver(context, payload, id)
      // Sites without a cron job still get their retries and deletions this way.
      await settleStarted(context, payload)
      await deliverDue(context, payload, 5)
      if (keepDays) await deleteExpired(context, payload, form.id)
      await finishDeletions(payload, slugs.locks)
      await deleteAbandonedFiles(context, payload)
      for (const id of await settleOverdue(context, payload, { limit: 5 })) await deliver(context, payload, id)
    })
  }
  async function inBackground(payload: Payload, work: () => Promise<void>) {
    const quietly = () => work().catch((error: unknown) => payload.logger.error({ msg: `[payload-forms] follow-ups stopped: ${safeMessage(error)}` }))
    if (options.followUps?.background) options.followUps.background(quietly)
    else await Promise.race([quietly(), new Promise((done) => setTimeout(done, 5000).unref())])
  }

  /**
   * Asks the extensions and the site's own spam check. `data` is always what the live version says: a visitor
   * chooses which version they answer, and must not get around a stricter check by choosing an older one.
   */
  async function check(args: VerifyArgs, data: unknown): Promise<SubmitErrorCode | undefined> {
    try {
      for (const extension of options.extensions ?? []) {
        if (extension.verify && !(await extension.verify({ ...args, settings: extensionData(data, extension.name) }))) return 'verificationFailed'
      }
      if (verify && !(await verify(args))) return 'verificationFailed'
    } catch (error) {
      args.req.payload.logger.error({ msg: `[payload-forms] the spam check for form ${args.form.id} failed: ${safeMessage(error)}` })
      return 'unavailable'
    }
  }

  /** Lets the extensions and the site store something of their own in the same transaction. Resolves to what is wrong with the answers, if anything. */
  async function save(args: SaveArgs, data: unknown, transaction: boolean, starts: Starts): Promise<Record<string, AnswerError> | undefined> {
    const all = [...(options.extensions ?? []).flatMap((extension) => (extension.save ? [() => extension.save!({ ...args, req: forSaving(args.req), settings: extensionData(data, extension.name) })] : [])), ...(options.submissions?.save ? [() => options.submissions!.save!({ ...args, req: forSaving(args.req) })] : [])]
    if (!all.length) return
    if (!transaction) throw new Error('`save` needs a transaction, and the database started none.')
    const { payload, transactionID } = args.req
    for (const run of all) {
      const wrong = await run()
      const refused = wrong && Object.keys(wrong).length > 0
      // It may have caught an error because someone else wrote at the same moment, and says now that something is wrong.
      if (!refused || starts.mayBeHidden) await assertTogether(payload, args.req, transactionID, async () => Boolean(await lookAgain(context, payload, args.response.id, args.req)))
      if (refused) return wrong
    }
  }

  /** Takes one file, before the form is sent. The body is the file itself. */
  const upload: Endpoint = {
    path: '/:id/files', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const { question: wanted, version: number, ending } = (req.query ?? {}) as Record<string, unknown>
      // Payload reads options from here, such as edits to pictures. Those are not for visitors.
      req.query = {}
      const maxBytes = maxFileBytes(context)!
      // Like JSON, a type that other sites can't send without asking.
      if (!/^application\/octet-stream\b/i.test(req.headers.get('content-type') ?? '')) return refuse(req, 'badRequest')
      const id = toId(context, payload, req.routeParams?.id)
      if (id === undefined) return refuse(req, 'notFound')
      const visitor = limit?.visitor(req)
      if (limit && visitor && (await limit.store.hit(`${id}:files:${visitor}`, limit.windowSeconds * 1000)) > limit.max) return refuse(req, 'tooManyRequests')

      const live = await findLive(context, payload, id, req)
      if (!live) return refuse(req, 'notFound')
      if (!(await mayRespond({ req, form: live.form }))) return refuse(req, 'notAllowed')
      if (live.closed) return refuse(req, 'closed')
      const version = /^\d{1,9}$/.test(String(number)) ? await usableVersion(req, live.form.id, live.latest, Number(number)) : undefined
      if (!version) return refuse(req, 'formChanged')
      const question = version.definition.pages.flatMap(({ questions }) => questions).find(({ id, type }) => id === wanted && type === 'file')
      if (!question || typeof ending !== 'string' || !fileType(ending)) return refuse(req, 'badRequest')
      if (await tooManyWaiting(context, req, live.form.id)) {
        payload.logger.error({ msg: `[payload-forms] form ${live.form.id} takes no more files, because too many are waiting for their form to be sent` })
        return refuse(req, 'unavailable')
      }
      // Before the file is read, so that programs can't make the server do the work.
      const refused = await check({ req, form: live.form, answers: {}, token: req.headers.get('x-form-token') ?? undefined, sending: 'file' }, live.latest.extensions)
      if (refused) return refuse(req, refused)

      const bad = (problem: AnswerError) => reply(req, { ok: false, error: 'badFile', problem } satisfies UploadResult, STATUS.badFile)
      const data = await readBytes(req, maxBytes)
      const size = data === 'tooLarge' ? maxBytes + 1 : data.byteLength
      const problem = checkFile({ name: `file.${ending}`, size }, question.settings as FileSettings, maxBytes)
      if (problem) return bad(problem)
      if (!contentFits(ending, data as Buffer)) return bad({ code: 'fileContent' })
      try {
        return reply(req, { ok: true, file: await storeFile(context, req, { form: live.form.id, question: question.id, restricted: question.restricted || restrictedIn(live.latest.definition).includes(question.id), ending, data: data as Buffer }) } satisfies UploadResult, 200)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not store a file for form ${live.form.id}: ${safeMessage(error)}` })
        return refuse(req, 'unavailable')
      }
    },
  }

  /** The version the visitor filled in: the live one, or one replaced only a short while ago. */
  async function usableVersion(req: PayloadRequest, form: number | string, latest: VersionDoc, number: number) {
    if (number === latest.number) return latest
    if (number < 1 || number > latest.number) return
    const { docs } = await req.payload.find({
      collection: slugs.versions, depth: 0, pagination: false, sort: 'number', limit: 2,
      where: { and: [{ form: { equals: form } }, { number: { in: [number, number + 1] } }] },
      // Visitors cannot read versions. This one was public when they opened the form.
      overrideAccess: true, req,
    })
    const [version, next] = docs as unknown as VersionDoc[]
    if (!version || !next || version.number !== number || missingTypes(version.definition, types).length || misfits(version.definition, types, context.custom).length || outdated(options.extensions ?? [], version.definition, version.extensions).length) return
    return Date.now() - Date.parse(next.createdAt) <= graceMinutes * 60_000 ? version : undefined
  }

  /** The form as its team sees it, for those who may see it. */
  async function formOf(req: PayloadRequest, id: number | string | undefined): Promise<FormInfo | undefined> {
    const doc = req.user && id !== undefined ? await req.payload.findByID({ collection: slugs.forms, id, draft: true, depth: 0, disableErrors: true, req, overrideAccess: false }) as unknown as FormInfo['doc'] & { id: number | string; title: string } | null : null
    return doc ? { id: doc.id, title: doc.title, doc } : undefined
  }

  /** Why the choices can't be looked up, for whoever works on the form. The rest is in the log. */
  const sayLookup = (payload: Payload, form: FormInfo, error: unknown): string => {
    payload.logger.error({ msg: `[payload-forms] could not look up the choices of form ${form.id}: ${safeMessage(error)}` })
    return error instanceof PlainError ? error.message : 'The choices couldn’t be looked up. Ask your developer to look at the log.'
  }

  /** What each source offers this form right now, for the builder. Also prices, which visitors only get where the form calculates with them. */
  const choices: Endpoint = {
    path: '/:id/choices', method: 'get',
    handler: async (req) => {
      const { payload } = req
      const form = await formOf(req, toId(context, payload, req.routeParams?.id))
      // A site can let everyone read its forms. Only those who build them get this.
      if (!form || !(await mayReadLike(context, req, form.id))) return refuse(req, 'notFound')
      const found: Record<string, OfferedChoices> = {}
      for (const { name } of options.choiceSources ?? []) {
        try {
          found[name] = { choices: await offeredBy(context, payload, form, name) }
        } catch (error) {
          found[name] = { problem: sayLookup(payload, form, error) }
        }
      }
      return reply(req, { sources: found }, 200)
    },
  }

  /** Lets the builder's test check answers like the live form would. Stores nothing. */
  const test: Endpoint = {
    path: '/:id/test', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const id = toId(context, payload, req.routeParams?.id)
      // Only for those who may see the form.
      const form = await formOf(req, id)
      if (!form) return refuse(req, 'notFound')
      const body = await readJson(req, 2_000_000)
      if (body === 'tooLarge') return refuse(req, 'tooLarge')
      if (!isRecord(body)) return refuse(req, 'badRequest')
      const all = options.extensions ?? []
      const [definition, extensions] = [upgradeDefinition(all, body.definition, 'current') as FormDefinition, upgradeSettings(all, body.extensions, 'current')]
      // Better no answer than a wrong one.
      const unclear = (message: string) => reply(req, { ok: false, error: 'unavailable', message }, 200)
      const [issue] = validateDefinition(definition, types)
      if (issue) return unclear(issue.message)
      if (definition.payment && !options.payments) return unclear(sayNotReady('none'))
      if (outdated(all, definition, extensions).length) return unclear('This site can’t read a part of this form.')
      const { planned: automatic, problems } = planAutomatic(options, { definition, extensions }, types, actions)
      if (problems.length) return unclear(problems.join(' '))
      // The builder can have been open since before an action changed.
      const [broken] = validateFollowUps(body.followUps, definition, types, actions.filter(({ hidden }) => !hidden))
      if (broken) return unclear(broken.message)
      // With what is on offer now, as visitors would get it.
      const filled = await offeredTo(context, payload, form, definition).catch((error: unknown) => sayLookup(payload, form, error))
      if (typeof filled === 'string') return unclear(filled)
      const { errors } = evaluate({ definition: filled, followUps: body.followUps, automatic }, body.answers)
      return reply(req, (Object.keys(errors).length ? { ok: false, error: 'invalidAnswers', answers: errors } : { ok: true }) satisfies SubmitResult, 200)
    },
  }

  /** The pictures the templates use. */
  const picture: Endpoint = {
    path: '/art/:name', method: 'get',
    handler: (req) => {
      const name = String(req.routeParams?.name).replace(/\.svg$/, '')
      if (!Object.hasOwn(art, name)) return refuse(req, 'notFound')
      return new Response(art[name], { headers: headersWithCors({ req, headers: new Headers({
        'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
      }) }) })
    },
  }

  /** All responses to a form as a spreadsheet. */
  const exportCsv: Endpoint = {
    path: '/:id/export', method: 'get',
    handler: async (req) => {
      const { payload } = req
      const id = toId(context, payload, req.routeParams?.id)
      if (!req.user || id === undefined) return refuse(req, 'notFound')
      // Only what this user may read.
      const mine = { req, overrideAccess: false, depth: 0 } as const
      const form = await payload.findByID({ collection: slugs.forms, id, draft: true, disableErrors: true, ...mine }) as unknown as { title?: string } | null
      const { stages } = (await payload.findByID({ collection: slugs.forms, id, draft: false, disableErrors: true, ...mine }) ?? {}) as { stages?: unknown }
      const known = readStages(stages)
      if (!form) return refuse(req, 'notFound')
      const { docs } = await payload.find({ collection: slugs.versions, where: { form: { equals: id } }, sort: '-number', pagination: false, ...mine })
      const versions = docs as unknown as VersionDoc[]
      const cols = columns(versions, types)
      const { status, stage, assignee } = req.query ?? {}
      const booking = req.query?.booking
      const payment = req.query?.payment
      const person = assignee === 'none' ? undefined : toIdOf(context.users, payload, assignee)
      if (assignee && assignee !== 'none' && person === undefined) return refuse(req, 'badRequest')
      const limited = versions.some(({ definition }) => canBeFull(definition))
      const paying = options.payments && versions.some(({ definition }) => definition.payment)
      const where: Where = { and: [{ form: { equals: id } }, ...bookingFilter(booking), ...(options.payments ? paymentFilter(payment) : []), ...(status === 'new' || status === 'open' || status === 'done' ? [{ status: { equals: status } }] : []), ...(typeof stage === 'string' && stage ? [{ stage: { equals: stage } }] : []), ...(assignee ? [{ assignee: person === undefined ? { exists: false } : { equals: person } }] : [])] }
      interface Row { id: number | string; version: number | string; answers: unknown; chosen?: unknown; withheld?: string[]; createdAt: string; booking?: string; status?: string; stage?: string; note?: string; locale?: string; payment?: string; paymentAmount?: number; paymentCurrency?: string; paymentRefunded?: number; paymentTest?: boolean; paidAt?: string; paymentReference?: string }
      const until = new Date().toISOString()
      // Continues after the last row and not at a page number: the list can change while it is read.
      const after = async (last: Row | undefined) => (await payload.find({
        collection: slugs.responses, sort: ['createdAt', 'id'], limit: BATCH, pagination: false, ...mine,
        where: { and: [where, { createdAt: { less_than_equal: until } }, ...(last ? [{ or: [{ createdAt: { greater_than: last.createdAt } }, { and: [{ createdAt: { equals: last.createdAt } }, { id: { greater_than: last.id } }] }] }] : [])] },
      })).docs as unknown as Row[]
      const encoder = new TextEncoder()
      let last: Row | undefined
      let done = false
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (done) return controller.close()
          // The first characters tell Excel that this is UTF-8.
          let text = !last ? `\uFEFF${row(['Response', 'Sent', 'Status', ...(limited ? ['Place'] : []), ...(paying ? ['Payment', 'Amount', 'Refunded amount', 'Currency', 'Paid at', 'Payment reference'] : []), ...cols.map(heading), 'Note', 'Language'])}` : ''
          const docs = await after(last)
          for (const response of docs) {
            const version = versions.find((version) => version.id === response.version)
            text += row([String(response.id), response.createdAt, sayStage(known, response), ...(limited ? [PLACE[response.booking ?? 'confirmed'] ?? ''] : []), ...(paying ? payCells(response) : []), ...responseRow(response, cols, version && withChosen(version.definition, response.chosen), types), response.note ?? '', response.locale ?? ''])
          }
          last = docs.at(-1)
          done = docs.length < BATCH
          controller.enqueue(encoder.encode(text))
        },
      })
      const name = `${(form.title || 'form').normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'form'}-responses.csv`
      return new Response(body, { headers: headersWithCors({ req, headers: new Headers({
        'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      }) }) })
    },
  }

  /** How full a form is, for the people who see its responses. */
  const places: Endpoint = {
    path: '/:id/places', method: 'get',
    handler: async (req) => {
      const { payload } = req
      const id = toId(context, payload, req.routeParams?.id)
      const mine = { req, overrideAccess: false, depth: 0 } as const
      if (!req.user || id === undefined || !(await payload.findByID({ collection: slugs.forms, id, draft: true, disableErrors: true, ...mine }))) return refuse(req, 'notFound')
      // The numbers count every response, so they are for those who may read every one. This fails for those who may read none.
      const every = async () => (await payload.count({ collection: slugs.responses, where: { and: [{ form: { equals: id } }, { or: [{ state: { exists: false } }, { state: { in: ['accepted', 'granting'] } }] }] }, req, overrideAccess: true })).totalDocs
      // Before and after, because responses come and go in between. Otherwise one that goes could stand for one they can't see.
      const seesAll = async () => {
        const before = await every()
        const seen = (await payload.count({ collection: slugs.responses, where: { form: { equals: id } }, req, overrideAccess: false })).totalDocs
        return seen >= before && seen >= await every()
      }
      // Again, because that can also be why it doesn't add up.
      if (!(await seesAll()) && !(await seesAll())) return refuse(req, 'notFound')
      const stored = await latestVersion(context, payload, id, req)
      // The published form: whose courses these are depends on it. Whether this user may see it was asked above.
      const form = await payload.findByID({ collection: slugs.forms, id, depth: 0, draft: false, disableErrors: true, req, overrideAccess: true }) as unknown as { id: number | string; title: string } | null
      const latest = stored && form ? await withChoices(context, payload, { id: form.id, title: form.title, doc: form as never }, stored).catch((error: unknown) => {
        payload.logger.error({ msg: `[payload-forms] could not look up the choices of form ${id}: ${safeMessage(error)}` })
        return stored
      }) : stored
      const now = latest && await placesNow(context, payload, id, latest)
      if (!now) return reply(req, { pools: [] }, 200)
      const offers = offersIn(latest.definition)
      // Only these: the inbox knows the choices that are in the form itself.
      const labels = new Map(sourcedQuestions(latest.definition).flatMap(({ id: question, settings }) => ((settings.choices ?? []) as Choice[]).map((choice) => [poolOf(question, choice.id), choice.label] as const)))
      const seen = new Set<string>()
      const pools = [...now.limits].flatMap(([pool, max]) => {
        const places = offers?.picks.get(pool)?.pools.join()
        // Two questions can offer the same course.
        if (places !== undefined && seen.has(places)) return []
        if (places !== undefined) seen.add(places)
        const taken = now.taken.get(pool) ?? 0
        // How many wait is only said about this form. Those of another one show no more than that the free places aren't.
        return [{ pool, ...(labels.has(pool) && { label: labels.get(pool) }), max, taken, ...(taken < max && now.full.includes(pool) && { kept: true }) }]
      })
      return reply(req, { waiting: now.waiting, waitingList: latest.definition.places?.waitingList === true, pools }, 200)
    },
  }

  /** Where the payment service says that something happened. What exactly, we ask it ourselves. */
  const webhook: Omit<Endpoint, 'path'> = {
    method: 'post',
    handler: async (req) => {
      const { payload } = req
      const account = String(req.routeParams?.account ?? 'default')
      const ok = () => reply(req, { ok: true }, 200)
      // The same answer for an account that isn't there: nobody should learn which ones are.
      const refused = () => reply(req, { ok: false }, 400)
      const body = await readBytes(req, 1_000_000)
      if (body === 'tooLarge') return refused()
      try {
        // Looking up keys can fail in other ways for an account that isn't there. That must not show either.
        const connection = await options.payments!.open(account, payload).catch((error: unknown) => { payload.logger.error({ msg: `[payload-forms] could not look up the keys for a payment webhook: ${safeMessage(error)}` }); return undefined })
        if (typeof connection !== 'object') {
          payload.logger.error({ msg: `[payload-forms] a payment webhook came in for an account without usable keys` })
          return refused()
        }
        const about = await connection.read(body, req.headers)
        if (typeof about === 'object' && 'unsigned' in about) {
          payload.logger.warn({ msg: `[payload-forms] refused a payment webhook for the account “${account}”, because its signature is wrong. If it came from Stripe, check the webhook secret.` })
          if (about.unsigned) await noteRefused(context, payload, account, about.unsigned)
          return refused()
        }
        if (about === 'thin') {
          payload.logger.error({ msg: `[payload-forms] can’t read the payment webhooks for the account “${account}”, because Stripe sends them in the format “Thin”. Create the event destination in Stripe again with the format “Snapshot”.` })
          await noteRefused(context, payload, account)
          return refused()
        }
        await clearRefused(context, payload, account)
        // Other things can happen on the same account.
        if (about === 'other') return ok()
        // The id we stored could be gone, so what Stripe has with the payment counts as well.
        const page = 'session' in about ? about : await connection.pageOf(about.reference)
        if (!page) return ok()
        if (!(await belongsTo(context, payload, page.response, account))) {
          if ('session' in about) await keepOrphan(context, payload, connection, account, page)
          return ok()
        }
        const settled = await settlePayment(context, payload, page.response, page)
        if (settled?.ready.length) await inBackground(payload, async () => { for (const one of settled.ready) await deliver(context, payload, one) })
        return ok()
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not take in a payment webhook: ${safeMessage(error)}` })
        // They send it again later.
        return reply(req, { ok: false }, 500)
      }
    },
  }

  /** Lets whoever sent a form see how their payment stands, go to the payment page, or stop paying. */
  const payment: Endpoint = {
    path: '/:id/payment', method: 'post',
    handler: async (req) => {
      const { payload } = req
      req.query = {}
      if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return refuse(req, 'badRequest')
      const form = toId(context, payload, req.routeParams?.id)
      if (form === undefined) return refuse(req, 'notFound')
      const body = await readJson(req, 10_000)
      if (!isRecord(body)) return refuse(req, 'badRequest')
      const act = body.pay === true || body.stop === true ? 'pay' : body.check === true ? 'check' : undefined
      const visitor = limit?.visitor(req)
      // A page that waits for its payment asks every few seconds.
      if (limit && visitor && (await limit.store.hit(`${form}:${act ?? 'paying'}:${visitor}`, limit.windowSeconds * 1000)) > limit.max * (act ? 1 : 10)) return refuse(req, 'tooManyRequests')
      const id = readToken(payload, form, body.token)
      if (id === undefined) return refuse(req, 'notFound')
      try {
        let status: PaymentStatus | undefined
        if (body.pay === true) {
          const live = await findLive(context, payload, form, req)
          const allowed = Boolean(live && await mayRespond({ req, form: live.form }))
          // Someone who may not answer right now, for example because they are signed out, keeps what they were promised.
          status = await pay(context, payload, id, { mayStart: allowed && !live!.closed, paused: Boolean(live && (live.paused || (!allowed && !live.closed))), offers: live && offersIn(live.latest.definition) })
        } else status = await (body.stop === true ? stopPaying : body.check === true ? checkPayment : paymentStatus)(context, payload, id)
        return status ? reply(req, { ok: true, payment: status } satisfies PaymentResult, 200) : refuse(req, 'notFound')
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not go on with the payment of response ${id}: ${safeMessage(error)}` })
        return refuse(req, 'unavailable')
      }
    },
  }

  /** Whether a form can take money, for the people who edit it. */
  const payments: Endpoint = {
    path: '/:id/payments', method: 'get',
    handler: async (req) => {
      const { payload } = req
      const id = toId(context, payload, req.routeParams?.id)
      const form = req.user && id !== undefined ? await payload.findByID({ collection: slugs.forms, id, draft: true, depth: 0, disableErrors: true, req, overrideAccess: false }) as unknown as { id: number | string; title: string } | null : null
      if (!form) return refuse(req, 'notFound')
      const ready = await readyFor(context, payload, { id: form.id, title: form.title, doc: form }, { fresh: true })
      if (typeof ready === 'string') return reply(req, { ready: false, message: sayNotReady(ready) }, 200)
      const warnings = await warningsFor(context, payload, form.id, ready)
      return reply(req, { ready: true, test: ready.connection.test, ...(warnings.length > 0 && { warnings }) }, 200)
    },
  }

  return [...(options.payments ? [{ ...webhook, path: '/payments/webhook' }, { ...webhook, path: '/payments/webhook/:account' }, payment] : []), payments, ...(options.drafts ? [createDraftEndpoint(context)] : []), picture, read, submit, test, choices, places, exportCsv, ...(options.uploads ? [upload] : []), ...(options.insights === false ? [] : createInsightsEndpoints(context, { limit, mayRespond, usableVersion }))]
}

const PLACE: Record<string, string> = { confirmed: 'Has a place', waiting: 'Waiting', canceled: 'Canceled' }
/** Those from before the form could be full have a place too. */
const bookingFilter = (booking: unknown): Where[] =>
  booking === 'waiting' || booking === 'canceled' ? [{ booking: { equals: booking } }] : booking === 'confirmed' ? [{ or: [{ booking: { exists: false } }, { booking: { equals: 'confirmed' } }] }] : []
/**
 * Money that someone has to decide about: everything the inbox shows in red. A failed refund that they made good since
 * stays in `paymentProblem`, with `past`. Payload reads `exists` inside JSON backwards when it comes as text, so this can't be sent as a query.
 */
const ATTENTION: Where = { or: [{ payment: { equals: 'disputed' } }, { and: [{ payment: { in: ['paid', 'partlyRefunded'] } }, { or: [
  { booking: { equals: 'canceled' } }, { 'paymentProblem.kind': { exists: true } },
  { and: [{ paymentProblem: { exists: true } }, { 'paymentProblem.refund.past': { exists: false } }] },
] }] }] }
const paymentFilter = (payment: unknown): Where[] =>
  payment === 'attention' ? [ATTENTION] :
  payment === 'noPlace' ? [{ payment: { in: ['paid', 'partlyRefunded', 'disputed'] } }, { booking: { equals: 'canceled' } }] : (PAYMENT_STATES as readonly unknown[]).includes(payment) ? [{ payment: { equals: payment } }] : []
const payCells = ({ payment, paymentAmount, paymentRefunded, paymentCurrency, paymentTest, paidAt, paymentReference }: { payment?: string; paymentAmount?: number; paymentCurrency?: string; paymentRefunded?: number; paymentTest?: boolean; paidAt?: string; paymentReference?: string }) =>
  payment ? [`${PAYMENT_LABELS[payment as keyof typeof PAYMENT_LABELS] ?? payment}${paymentTest ? ' (test)' : ''}`, String(paymentAmount ?? ''), String(paymentRefunded ?? ''), paymentCurrency ?? '', paidAt ?? '', paymentReference ?? ''] : ['', '', '', '', '', '']
/** Responses read at once for an export. */
const BATCH = 200

export function createResponseEndpoints(context: FormsContext): Endpoint[] {
  const { options, slugs } = context
  /** Tries a follow-up again right now. For anyone who may change the response. */
  const retry: Endpoint = {
    path: '/:id/follow-ups/:delivery/retry', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const { id, delivery } = req.routeParams as { id: string; delivery: string }
      if (!req.user || !(await mayUpdate(payload, req, id))) return reply(req, { ok: false }, 404)
      const { docs } = await payload.find({
        collection: slugs.deliveries, depth: 0, limit: 1, pagination: false, req, overrideAccess: false,
        where: { and: [{ id: { equals: delivery } }, { response: { equals: id } }] },
      })
      const doc = docs[0] as unknown as { id: number | string; status: string } | undefined
      if (!doc) return reply(req, { ok: false }, 404)
      return reply(req, { ok: true, status: await deliver(context, payload, doc.id, { again: true }) }, 200)
    },
  }
  async function mayUpdate(payload: Payload, req: PayloadRequest, id: string) {
    const allowed = await ask(payload.collections[slugs.responses]!.config.access.update, slugs.responses, { req, id })
    if (!allowed) return false
    const where = { id: { equals: id } }
    const readable = await payload.count({ collection: slugs.responses, where, req, overrideAccess: false })
    if (!readable.totalDocs || typeof allowed !== 'object') return readable.totalDocs > 0
    // The access rule itself, which may use hidden fields. Payload refuses those in a query that isn't its own.
    return (await payload.count({ collection: slugs.responses, where: { and: [where, allowed] }, req, overrideAccess: true })).totalDocs > 0
  }
  /** Gives someone a place, or cancels it. For anyone who may change the response. */
  const place: Endpoint = {
    path: '/:id/place', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const { id } = req.routeParams as { id: string }
      if (!req.user || !(await mayUpdate(payload, req, id))) return reply(req, { ok: false }, 404)
      const body = await readJson(req, 10_000)
      if (body === 'tooLarge' || !isRecord(body) || (body.booking !== 'confirmed' && body.booking !== 'canceled')) return reply(req, { ok: false }, 400)
      try {
        if (options.payments && body.booking === 'canceled') {
          // First, or someone could still pay for a place they no longer have.
          const before = await paymentStatus(context, payload, id)
          const after = before?.state === 'unpaid' ? await stopPaying(context, payload, id) : undefined
          if (after && after.state !== 'unpaid') return reply(req, { ok: false, error: 'changed', errors: [{ message: 'They paid a moment ago. Reload the page to see it.' }] }, 409)
        }
        const result = await changeBooking(context, payload, id, body.booking, { over: body.over === true && ((documents) => mayChange(context, req, documents)), req })
        // Also without `over`: nobody should be asked whether to go over a limit when they may not.
        const denied = !result.ok && (result.error === 'overNotAllowed' || (result.error === 'full' && result.documents.length > 0 && !(await mayChange(context, req, result.documents))))
        if (denied) return reply(req, { ok: false, error: 'overNotAllowed', errors: [{ message: 'It’s full. Other forms can offer these places too, so only someone who may edit what this person signed up for can give more of them.' }] }, 403)
        if (!result.ok) return reply(req, { ok: false, error: result.error, errors: [{ message: result.error === 'full' ? 'It’s full.' : 'Someone else changed this response in the meantime. Try again.' }] }, 409)
        const { ready, booking } = result
        for (const one of ready) await deliver(context, payload, one)
        // They may have pressed Pay between the two. From here on they can't, so this closes the last page there can be.
        if (options.payments && booking === 'canceled') await stopPaying(context, payload, id).catch((error: unknown) => payload.logger.error({ msg: `[payload-forms] could not close the payment page of response ${id}, whose place was canceled: ${safeMessage(error)}` }))
        return reply(req, { ok: true, booking }, 200)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not change the place of response ${id}: ${safeMessage(error)}` })
        return reply(req, { ok: false, errors: [{ message: 'That didn’t work. Try again.' }] }, 503)
      }
    },
  }
  /** Asks the payment service again, for anyone who may change the response. With `link`, only says where the visitor pays. */
  const payment: Endpoint = {
    path: '/:id/payment', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const { id } = req.routeParams as { id: string }
      if (!req.user || !(await mayUpdate(payload, req, id))) return reply(req, { ok: false }, 404)
      const body = await readJson(req, 10_000)
      try {
        if (isRecord(body) && body.link === true) {
          const found = await payingLink(context, payload, id)
          if (found === 'nowhere') return reply(req, { ok: false, errors: [{ message: 'This site doesn’t say where its forms are, so there is no link to pay. Ask your developer to set `formURL` and `serverURL`.' }] }, 409)
          return found ? reply(req, { ok: true, link: found.link }, 200) : reply(req, { ok: false }, 404)
        }
        const settled = await settlePayment(context, payload, id)
        for (const one of settled?.ready ?? []) await deliver(context, payload, one)
        return settled ? reply(req, { ok: true }, 200) : reply(req, { ok: false }, 404)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not look up the payment of response ${id}: ${safeMessage(error)}` })
        return reply(req, { ok: false, errors: [{ message: 'Stripe couldn’t be asked right now. Try again later.' }] }, 503)
      }
    },
  }
  /** Payload's own list, but only of those whose payment needs attention. */
  const attention: Endpoint = {
    path: '/attention', method: 'get',
    handler: async (req) => {
      if (!req.user) return reply(req, { ok: false }, 404)
      const { where, page, limit, sort } = req.query as { where?: unknown; page?: string; limit?: string; sort?: string }
      const found = await req.payload.find({
        collection: slugs.responses, where: { and: [...(isRecord(where) ? [where as Where] : []), ATTENTION] },
        page: Number(page) || 1, limit: Math.min(Number(limit) || 10, BATCH), sort: typeof sort === 'string' ? sort : '-createdAt', depth: 0, req, overrideAccess: false,
      })
      return Response.json(found, { headers: headersWithCors({ req, headers: new Headers({ 'Cache-Control': 'no-store' }) }) })
    },
  }
  return [retry, place, ...(options.payments ? [payment, attention] : [])]
}

/**
 * The visitor's address. Each proxy adds the address it was called from to the
 * end of `x-forwarded-for`, so only the last entries can be trusted: anything
 * before them may be made up by the visitor.
 */
function visitorAddress(proxies: number) {
  if (!Number.isInteger(proxies) || proxies < 1) {
    throw new Error('[payload-forms] `submissions.rateLimit.proxies` must be 1 or more. If no proxy stands in front of your server, set `submissions.rateLimit.visitor` instead.')
  }
  return (req: PayloadRequest): string | undefined => {
    const forwarded = req.headers.get('x-forwarded-for')?.split(',').map((address) => address.trim()).filter(Boolean)
    return forwarded?.length ? forwarded[Math.max(forwarded.length - proxies, 0)] : req.headers.get('x-real-ip')?.trim() || undefined
  }
}

const toLocale = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(value) ? value : undefined
