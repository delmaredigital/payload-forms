import { createHmac, hkdfSync } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'
import { stableStringify } from '../core/util.js'
import { attachFiles } from './files.js'
import { deliver, writeFollowUps, type PlannedFollowUp } from './followUps.js'
import { safeMessage } from './log.js'
import type { FormsContext } from './options.js'

type Id = number | string
/** Stored with a response, so that anyone can complete it when the server stops halfway. */
export interface Todo { files: Id[]; followUps: PlannedFollowUp[] }
export interface StartedResponse { id: Id; form: Id; digest?: string | null; pending?: boolean | null; todo?: Todo | null }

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
    select: { form: true, digest: true, pending: true, todo: true } as never, showHiddenFields: true,
    // Visitors cannot read responses. Nothing of this is returned to them.
    overrideAccess: true,
  })
  return docs[0] as unknown as StartedResponse | undefined
}

/**
 * Does what is left to do for a stored response. It may be repeated, also by
 * several servers at once. Returns the follow-ups that are ready now, or
 * undefined when one of its files belongs to another response.
 */
export async function complete(context: FormsContext, payload: Payload, { id, form, pending, todo }: StartedResponse, req?: PayloadRequest): Promise<Id[] | undefined> {
  if (!pending) return []
  if (!(await attachFiles(context, payload, id, todo?.files ?? [], req))) return
  const deliveries = await writeFollowUps(context, payload, { form, response: id, planned: todo?.followUps ?? [] }, req)
  await payload.db.updateOne({ collection: context.slugs.responses, id, data: { pending: false, todo: null }, req })
  return deliveries
}

/** Takes back a response that can't be completed. Files it doesn't own stay with their response. */
export async function takeBack({ slugs, options }: FormsContext, payload: Payload, id: Id): Promise<void> {
  // The visitor may send these files again. Nobody else may do this directly.
  if (options.uploads) await payload.update({ collection: slugs.files, where: { response: { equals: id } }, data: { response: null } as never, depth: 0, overrideAccess: true })
  await payload.delete({ collection: slugs.responses, id, depth: 0, overrideAccess: true })
}

/** Completes responses whose request never came to its end, and does their follow-ups. */
export async function completeStarted(context: FormsContext, payload: Payload): Promise<void> {
  const { docs } = await payload.find({
    collection: context.slugs.responses, depth: 0, limit: 20, pagination: false, showHiddenFields: true, overrideAccess: true,
    select: { form: true, pending: true, todo: true } as never,
    // Until then, the request may still be at it.
    where: { and: [{ pending: { equals: true } }, { createdAt: { less_than: new Date(Date.now() - 120_000).toISOString() } }] },
  })
  for (const doc of docs as unknown as StartedResponse[]) {
    try {
      // The visitor was told that it didn't work, and chose the same file for the next try.
      const ready = await complete(context, payload, doc)
      if (!ready) await takeBack(context, payload, doc.id)
      for (const id of ready ?? []) await deliver(context, payload, id)
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not complete response ${doc.id}: ${safeMessage(error)}` })
    }
  }
}
