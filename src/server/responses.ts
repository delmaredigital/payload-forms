import { createHmac, hkdfSync } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'
import { stableStringify } from '../core/util.js'
import { attachFiles } from './files.js'
import { writeFollowUps, type PlannedFollowUp } from './followUps.js'
import { safeMessage } from './log.js'
import type { FormsContext } from './options.js'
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
export interface StartedResponse { id: Id; form: Id; digest?: string | null; state?: 'open' | 'accepted' | 'cancelled' | null; todo?: Todo | null }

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
    select: { form: true, digest: true, state: true, todo: true } as never, showHiddenFields: true,
    // Visitors cannot read responses. Nothing of this is returned to them.
    overrideAccess: true,
  })
  return docs[0] as unknown as StartedResponse | undefined
}

const stateOf = async ({ slugs }: FormsContext, payload: Payload, id: Id, req?: PayloadRequest): Promise<StartedResponse['state'] | 'gone'> => {
  // Only for the plugin's own bookkeeping.
  const doc = await payload.findByID({ collection: slugs.responses, id, depth: 0, disableErrors: true, showHiddenFields: true, select: { state: true } as never, overrideAccess: true, req }) as unknown as StartedResponse | null
  return doc ? doc.state ?? null : 'gone'
}

/**
 * Accepts a stored response and does what is left to do. It may be repeated,
 * also by several servers at once. Returns the follow-ups that are ready now,
 * or undefined when it can't be accepted: one of its files belongs to another
 * response, or it was cancelled.
 */
export async function complete(context: FormsContext, payload: Payload, { id, form, state, todo }: StartedResponse, { req, wait }: { req?: PayloadRequest; wait?: number } = {}): Promise<Id[] | undefined> {
  const { responses } = context.slugs
  if (!state) return []
  if (state === 'cancelled') return
  if (state === 'open') {
    if (!(await attachFiles(context, payload, id, todo ?? { files: [] }, req))) return
    let problem: unknown
    const accepted = await updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { equals: 'open' } }] }, { state: 'accepted' }, req).catch((error: unknown) => {
      // A transaction is broken now.
      if (req) throw error
      problem = error
    })
    if (!accepted) {
      // Someone else decided, or it worked and only the database's answer got lost.
      const now = await stateOf(context, payload, id, req)
      if (now === 'cancelled' || now === 'gone') return
      if (now === 'open') throw problem ?? new Error('The response could not be accepted.')
    }
  }
  try {
    const ready = await writeFollowUps(context, payload, { form, response: id, planned: todo?.followUps ?? [], wait }, req)
    await updateIf(payload, responses, { id: { equals: id } }, { state: null, todo: null }, req)
    return ready
  } catch (error) {
    // In a transaction, all of it is undone. Otherwise it is accepted already, and `settleStarted` does the rest.
    if (req) throw error
    payload.logger.error({ msg: `[payload-forms] could not write down the follow-ups of response ${id} yet: ${safeMessage(error)}` })
    return []
  }
}

/** Removes a response that can't be accepted. False when it already was. */
export async function cancel(context: FormsContext, payload: Payload, id: Id): Promise<boolean> {
  const { slugs, options } = context
  if (!(await updateIf(payload, slugs.responses, { and: [{ id: { equals: id } }, { state: { equals: 'open' } }] }, { state: 'cancelled' }))) {
    const state = await stateOf(context, payload, id)
    if (state === 'gone') return true
    if (state !== 'cancelled') return false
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
    select: { form: true, state: true, todo: true } as never,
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
