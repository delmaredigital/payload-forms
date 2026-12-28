import { createHmac, hkdfSync } from 'node:crypto'
import type { Payload, PayloadRequest, Where } from 'payload'
import { isPaid } from '../core/payment.js'
import { stableStringify } from '../core/util.js'
import { attachFiles } from './files.js'
import { writeFollowUps, type PlannedFollowUp } from './followUps.js'
import { safeMessage } from './log.js'
import { alone } from './mongo.js'
import type { FormsContext } from './options.js'
import { newId } from './ids.js'
import { givePlacesBack, isLimited, openRegister, placeFrom, takePlaces, type Booking, type Full } from './places.js'
import { updateIf } from './updateIf.js'

type Id = number | string
/** Stored with a response, so that someone else can go on when the server stops halfway. */
export interface Todo { files: Id[]; restricted?: Id[]; followUps: PlannedFollowUp[]; /** What still has to wait once this is done, for a place that someone gives. */ later?: PlannedFollowUp[]; /** Whether that place is only held for a payment. */ hold?: 'held' | null; /** When someone started to give it a place, or to ask for one again, in milliseconds. */ at?: number }
/**
 * Without transactions, a response is stored in steps. It is `open` while its
 * files are attached. Then one write decides: either it is `accepted`, and from
 * there on always completed, or `cancelled`, and removed. Visitors are only told
 * that it worked when it is accepted. Empty means there is nothing left to do.
 *
 * It is `free` when nothing limited the form a moment ago. It counts from then
 * on, but the form can have got a limit just before. So it is accepted only
 * after another look, and otherwise asks for a place like everyone else.
 *
 * It is `granting` while someone from the team gives it a place. Then the
 * register decides: with a place from this `turn` it is accepted, and otherwise
 * it stays what it was.
 */
export interface StartedResponse {
  id: Id; form: Id; booking?: Booking | null
  /** The decision that `todo` belongs to. Someone who is late can't clear what a newer one has to do. */
  turn?: string | null
  digest?: string | null; state?: 'open' | 'free' | 'accepted' | 'cancelled' | 'granting' | null; todo?: Todo | null
  /** What happens once someone who waits gets a place, or has paid. */
  later?: PlannedFollowUp[] | null
  /** How the payment stands, on sites that take them. See `payments.ts`. */
  payment?: string | null
  paymentRevision?: number | null
}
/** Responses that stay. Nobody should act on one that may still be taken back. */
export const ACCEPTED: Where = { or: [{ state: { exists: false } }, { state: { in: ['accepted', 'granting'] } }] }
/** The follow-ups that are ready now, or why a response can't be accepted. */
export type Completed = { ready: Id[]; booking?: Booking | null; unfinished?: true } | { refused: 'files' | 'canceled' } | ({ refused: 'full' } & Full)

/**
 * Recognizes the same answers sent again with the same key. It covers the form
 * and the key too, so equal answers in two responses can't be told from it, and
 * uses the key that protects the answers.
 */
export function digestOf({ options }: FormsContext, payload: Payload, form: Id, key: string, answers: unknown): string {
  const own = options.responses?.encrypt
  const secret = Buffer.from(hkdfSync('sha256', typeof own === 'string' ? own : payload.secret, '', 'payload-forms digest', 32))
  return createHmac('sha256', secret).update(stableStringify([form, key, answers ?? null])).digest('hex')
}

/** Only sites with payments have the fields for them. */
const forPayments = ({ options }: FormsContext) => (options.payments ? { payment: true, paymentRevision: true } : {})

export async function findStarted(context: FormsContext, payload: Payload, form: Id, key: string): Promise<StartedResponse | undefined> {
  const { docs } = await payload.find({
    collection: context.slugs.responses, where: { and: [{ form: { equals: form } }, { key: { equals: key } }] }, limit: 1, depth: 0, pagination: false,
    select: { form: true, digest: true, state: true, todo: true, booking: true, turn: true, ...forPayments(context) } as never, showHiddenFields: true,
    // Visitors cannot read responses. Nothing of this is returned to them.
    overrideAccess: true,
  })
  return docs[0] as unknown as StartedResponse | undefined
}

export const lookAgain = async (context: FormsContext, payload: Payload, id: Id, req?: PayloadRequest): Promise<StartedResponse | null> =>
  // Only for the plugin's own bookkeeping.
  await payload.findByID({ collection: context.slugs.responses, id, depth: 0, disableErrors: true, trash: true, showHiddenFields: true, select: { form: true, state: true, todo: true, booking: true, turn: true, later: true, ...forPayments(context) } as never, overrideAccess: true, req }) as unknown as StartedResponse | null

/** What happens now, and what only once someone who waits gets a place, or has paid. */
export function dueNow(planned: readonly PlannedFollowUp[], { booking, payment }: Pick<StartedResponse, 'booking' | 'payment'>) {
  const isDue = ({ followUp: { for: wanted = 'confirmed', after = 'payment' } }: PlannedFollowUp) =>
    (wanted === 'everyone' || wanted === (booking ?? 'confirmed'))
    // Nobody on the waiting list is asked to pay yet.
    && (!payment || after === 'sending' || booking === 'waiting' || isPaid(payment))
  return { now: planned.filter(isDue), later: planned.filter((one) => !isDue(one) && one.followUp.for !== 'waiting') }
}

/**
 * Accepts a stored response and does what is left to do. It may be repeated,
 * also by several servers at once. It refuses when one of its files belongs to
 * another response, when there is no place left, or when it was cancelled.
 *
 * In a transaction, a form that nothing limits leaves it `unfinished`: call this
 * again after the transaction. With `final`, it is accepted all the same,
 * because the site has saved something with it that can't be undone.
 */
export async function complete(context: FormsContext, payload: Payload, started: StartedResponse, { req, wait, final = false }: { req?: PayloadRequest; wait?: number; final?: boolean } = {}): Promise<Completed> {
  const { responses } = context.slugs
  const { id, form } = started
  let now = started
  while (now.state === 'open' || now.state === 'free') {
    const { state } = now
    const todo = now.todo ?? { files: [], followUps: [] }
    let booking: Booking | null = null
    /** What follows, if it still is as it was. False when someone else decided in the meantime. */
    const next = async (data: Partial<StartedResponse> & Record<string, unknown>): Promise<boolean> => {
      let problem: unknown
      if (await updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { equals: state } }] }, data, req).catch((error: unknown) => {
        // A transaction is broken now.
        if (req) throw error
        problem = error
      })) { now = { ...now, ...data }; return true }
      // It can have worked, with only the database's answer lost. What is stored counts.
      const stored = await lookAgain(context, payload, id, req)
      if (stored?.state === state && problem) throw problem
      now = stored ?? { ...now, state: 'cancelled' }
      return false
    }
    if (state === 'free') {
      // What others do now shows only after the transaction.
      if (req) return { ready: [], unfinished: true }
      // It is stored for everyone to see. Whoever limits the form after this look counts it, and whoever did before had no way to know of it.
      if (await isLimited(context, payload, form)) {
        // The time, so that nobody takes it for one that was left behind.
        if (await next({ state: 'open', todo: { ...todo, at: Date.now() } })) await openRegister(context, payload, form)
        continue
      }
    } else {
      if (!(await attachFiles(context, payload, id, todo, req))) return { refused: 'files' }
      const outcome = await takePlaces(context, payload, { form, id }, req)
      if ('full' in outcome) return { refused: 'full', ...outcome }
      if (outcome.free && !final) {
        await next({ state: 'free' })
        continue
      }
      booking = outcome.booking
    }
    // Nothing else to do, so one write is enough.
    if (state === 'free' && !todo.followUps.length && !now.payment) {
      if (await next({ state: null, todo: null })) return { ready: [], booking }
      continue
    }
    const followUps = dueNow(todo.followUps, { booking, payment: now.payment })
    await next({ state: 'accepted', turn: newId(), booking, todo: { ...todo, followUps: followUps.now }, later: followUps.later.length ? followUps.later : null, ...(now.payment && (booking === 'waiting' ? { paymentCheckAt: null } : { paymentHold: 'held' })) })
  }
  const { state, todo, turn, booking } = now
  if (state === 'cancelled') {
    // It may have got one between the two.
    if (started.state === 'open' || started.state === 'free') await givePlacesBack(context, payload, { form, id }, req)
    return { refused: 'canceled' }
  }
  // What the team is deciding about it has nothing to do with whoever sent it.
  if (!state || state === 'granting') return { ready: [], booking }
  try {
    const ready = await writeFollowUps(context, payload, { form, response: id, planned: todo?.followUps ?? [], wait }, req)
    await updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { equals: 'accepted' } }, turn ? { turn: { equals: turn } } : { turn: { exists: false } }] }, { state: null, todo: null, turn: null }, req)
    return { ready, booking }
  } catch (error) {
    // In a transaction, all of it is undone. Otherwise it is accepted already, and `settleStarted` does the rest.
    if (req) throw error
    payload.logger.error({ msg: `[payload-forms] could not write down the follow-ups of response ${id} yet: ${safeMessage(error)}` })
    return { ready: [], booking }
  }
}

/** Longer than it takes to give someone a place. */
const GRANTING = 2 * 60_000
/**
 * Finishes giving a place: the response follows what the register says. Without
 * `decided`, it goes on where someone stopped, once they had enough time.
 * Resolves to the follow-ups that are ready, or nothing when it got no place.
 */
export async function settleGrant(context: FormsContext, payload: Payload, { id, form, turn, todo }: StartedResponse, { decided, req }: { decided?: boolean; req?: PayloadRequest } = {}): Promise<Id[] | undefined> {
  if (!turn || (decided === undefined && (todo?.at ?? 0) > Date.now() - GRANTING)) return
  const there = decided ?? (await placeFrom(context, payload, { form, id }, req)).turn === turn
  const stillMine: Where = { and: [{ id: { equals: id } }, { state: { equals: 'granting' } }, { turn: { equals: turn } }] }
  if (!there) {
    await updateIf(payload, context.slugs.responses, stillMine, { state: null, turn: null, todo: null }, req)
    return
  }
  const accepted = { state: 'accepted', booking: 'confirmed', later: todo?.later?.length ? todo.later : null, ...(context.options.payments && { paymentHold: todo?.hold ?? null }) } as const
  if (!(await updateIf(payload, context.slugs.responses, stillMine, accepted, req))) {
    // It took so long that someone else went on with it, or the response is gone.
    const stored = await lookAgain(context, payload, id, req)
    if (stored?.booking !== 'confirmed') await givePlacesBack(context, payload, { form, id, only: { turn }, wait: stored?.booking === 'waiting' }, req)
    return stored?.booking === 'confirmed' ? [] : undefined
  }
  const done = await complete(context, payload, { id, form, turn, todo, ...accepted }, { ...(req && { req }), ...(decided === undefined && { wait: 0 }) })
  return 'ready' in done ? done.ready : []
}

/** Removes a response that can't be accepted. False when it already was. */
export async function cancel(context: FormsContext, payload: Payload, id: Id): Promise<boolean> {
  const { slugs, options } = context
  if (!(await updateIf(payload, slugs.responses, { and: [{ id: { equals: id } }, { state: { equals: 'open' } }] }, { state: 'cancelled' }))) {
    const stored = await lookAgain(context, payload, id)
    if (!stored) return true
    if (stored.state !== 'cancelled') return false
  }
  // The visitor may send these files again. Nobody else may do this directly.
  const { docs } = options.uploads ? await payload.find({ collection: slugs.files, where: { response: { equals: id } }, depth: 0, pagination: false, select: {}, overrideAccess: true }) : { docs: [] }
  for (const file of docs as { id: Id }[]) {
    // Someone else may be removing this response too, and a new one may have the file by now.
    await updateIf(payload, slugs.files, { and: [{ id: { equals: file.id } }, { response: { equals: id } }] }, { response: null })
  }
  await payload.delete({ collection: slugs.responses, where: { id: { equals: id } }, depth: 0, overrideAccess: true, ...alone(payload) })
  return true
}

/**
 * Goes on where a request stopped. What was accepted is completed. What was not
 * is removed, as a database with transactions would have done: the visitor was
 * never told that it worked, and may have sent the form again since.
 */
export async function settleStarted(context: FormsContext, payload: Payload): Promise<void> {
  const before = (minutes: number) => ({ createdAt: { less_than: new Date(Date.now() - minutes * 60_000).toISOString() } })
  const { docs } = await payload.find({
    collection: context.slugs.responses, depth: 0, limit: 20, pagination: false, showHiddenFields: true, overrideAccess: true,
    select: { form: true, state: true, todo: true, booking: true, turn: true, ...forPayments(context) } as never,
    // Until then, the request may still be at it.
    where: { or: [{ and: [{ state: { in: ['accepted', 'cancelled', 'granting'] } }, before(2)] }, { and: [{ state: { in: ['open', 'free'] } }, before(10)] }] },
  })
  for (const doc of docs as unknown as StartedResponse[]) {
    try {
      // `deliverDue` comes next and takes care of the follow-ups.
      if (doc.state === 'accepted') await complete(context, payload, doc, { wait: 0 })
      else if (doc.state === 'granting') await settleGrant(context, payload, doc)
      // It counts already, so it stays if it can.
      else if (doc.state === 'free') { if ('refused' in await complete(context, payload, doc, { wait: 0 })) await cancel(context, payload, doc.id) }
      else if (doc.state === 'cancelled' || (doc.todo?.at ?? 0) < Date.now() - 10 * 60_000) await cancel(context, payload, doc.id)
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not settle response ${doc.id}: ${safeMessage(error)}` })
    }
  }
}
