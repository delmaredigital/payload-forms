import { createHmac, hkdfSync } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'
import { stableStringify } from '../core/util.js'
import { attachFiles } from './files.js'
import { writeFollowUps, type PlannedFollowUp } from './followUps.js'
import { safeMessage } from './log.js'
import type { FormsContext } from './options.js'
import { newId } from './ids.js'
import { takePlaces, type Booking } from './places.js'
import { updateIf } from './updateIf.js'

type Id = number | string
/** Stored with a response, so that someone else can go on when the server stops halfway. */
export interface Todo { files: Id[]; restricted?: Id[]; followUps: PlannedFollowUp[] }
/**
 * Without transactions, a response is stored in steps. It is `open` while its
 * files are attached. Then one write decides: either it is `accepted`, and from
 * there on always completed, or `cancelled`, and removed. Visitors are only told
 * that it worked when it is accepted. Empty means there is nothing left to do.
 */
export interface StartedResponse {
  id: Id; form: Id; booking?: Booking | null
  /** The decision that `todo` belongs to. Someone who is late can't clear what a newer one has to do. */
  turn?: string | null
  digest?: string | null; state?: 'open' | 'accepted' | 'cancelled' | null; todo?: Todo | null
}
/** The follow-ups that are ready now, or why a response can't be accepted. */
export type Completed = { ready: Id[]; booking?: Booking | null } | { refused: 'files' | 'canceled' } | { refused: 'full'; full: string[]; left: ReadonlyMap<string, number> }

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

export async function findStarted({ slugs }: FormsContext, payload: Payload, form: Id, key: string): Promise<StartedResponse | undefined> {
  const { docs } = await payload.find({
    collection: slugs.responses, where: { and: [{ form: { equals: form } }, { key: { equals: key } }] }, limit: 1, depth: 0, pagination: false,
    select: { form: true, digest: true, state: true, todo: true, booking: true, turn: true } as never, showHiddenFields: true,
    // Visitors cannot read responses. Nothing of this is returned to them.
    overrideAccess: true,
  })
  return docs[0] as unknown as StartedResponse | undefined
}

const lookAgain = async ({ slugs }: FormsContext, payload: Payload, id: Id, req?: PayloadRequest): Promise<StartedResponse | null> =>
  // Only for the plugin's own bookkeeping.
  await payload.findByID({ collection: slugs.responses, id, depth: 0, disableErrors: true, showHiddenFields: true, select: { form: true, state: true, todo: true, booking: true, turn: true } as never, overrideAccess: true, req }) as unknown as StartedResponse | null

/** What happens now, and what only once someone who waits gets a place. */
function splitFollowUps(planned: readonly PlannedFollowUp[], booking: Booking | null) {
  const now = planned.filter(({ followUp: { for: wanted = 'confirmed' } }) => wanted === 'everyone' || wanted === (booking ?? 'confirmed'))
  return { now, later: booking === 'waiting' ? planned.filter(({ followUp: { for: wanted = 'confirmed' } }) => wanted === 'confirmed') : [] }
}

/**
 * Accepts a stored response and does what is left to do. It may be repeated,
 * also by several servers at once. It refuses when one of its files belongs to
 * another response, when there is no place left, or when it was cancelled.
 */
export async function complete(context: FormsContext, payload: Payload, started: StartedResponse, { req, wait }: { req?: PayloadRequest; wait?: number } = {}): Promise<Completed> {
  const { responses } = context.slugs
  const { id, form } = started
  let now = started
  if (now.state === 'open') {
    const todo = now.todo ?? { files: [], followUps: [] }
    if (!(await attachFiles(context, payload, id, todo, req))) return { refused: 'files' }
    const outcome = await takePlaces(context, payload, { form, id }, req)
    if ('full' in outcome) return { refused: 'full', ...outcome }
    const { booking } = outcome
    const followUps = splitFollowUps(todo.followUps, booking)
    const accepted = { state: 'accepted', turn: newId(), booking, todo: { ...todo, followUps: followUps.now }, later: followUps.later.length ? followUps.later : null } as const
    let problem: unknown
    const mine = await updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { equals: 'open' } }] }, accepted, req).catch((error: unknown) => {
      // A transaction is broken now.
      if (req) throw error
      problem = error
    })
    if (mine) now = { ...now, ...accepted }
    else {
      // Someone else decided, or it worked and only the database's answer got lost. What is stored counts.
      const stored = await lookAgain(context, payload, id, req)
      if (!stored || stored.state === 'cancelled') return { refused: 'canceled' }
      if (stored.state === 'open') throw problem ?? new Error('The response could not be accepted.')
      now = stored
    }
  }
  const { state, todo, turn, booking } = now
  if (state === 'cancelled') return { refused: 'canceled' }
  if (!state) return { ready: [], booking }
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
  await payload.delete({ collection: slugs.responses, where: { id: { equals: id } }, depth: 0, overrideAccess: true })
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
    select: { form: true, state: true, todo: true, booking: true, turn: true } as never,
    // Until then, the request may still be at it.
    where: { or: [{ and: [{ state: { in: ['accepted', 'cancelled'] } }, before(2)] }, { and: [{ state: { equals: 'open' } }, before(10)] }] },
  })
  for (const doc of docs as unknown as StartedResponse[]) {
    try {
      // `deliverDue` comes next and takes care of the follow-ups.
      if (doc.state === 'accepted') await complete(context, payload, doc, { wait: 0 })
      else await cancel(context, payload, doc.id)
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not settle response ${doc.id}: ${safeMessage(error)}` })
    }
  }
}
