import type { CollectionSlug, Payload, PayloadRequest } from 'payload'
import { claim, DELETION, release } from './locks.js'
import { safeMessage } from './log.js'
import { alone, inTransaction, isMongo } from './mongo.js'

/*
 * The SQL databases empty a relationship when what it points to is deleted, so
 * they show what a deletion left behind that stopped halfway. MongoDB doesn't.
 * Without a transaction, it is written down before.
 */
interface Deletion { owner: CollectionSlug; id: number | string; part: CollectionSlug; field: string }
const keyOf = ({ owner, id, part, field }: Deletion) => `${DELETION}${owner}:${part}:${field}:${id}`

export async function noteDeletion(req: PayloadRequest, locks: CollectionSlug, deletion: Deletion): Promise<void> {
  if (isMongo(req.payload) && !(await inTransaction(req))) await claim(req.payload, locks, keyOf(deletion))
}
export async function clearDeletion(req: PayloadRequest, locks: CollectionSlug, deletion: Deletion): Promise<void> {
  if (isMongo(req.payload) && !(await inTransaction(req))) await release(req.payload, locks, { key: keyOf(deletion) })
}
/** Deletes what belonged to something that is gone. */
export async function finishDeletions(payload: Payload, locks: CollectionSlug): Promise<void> {
  if (!isMongo(payload)) return
  // Only the plugin's own bookkeeping. Younger ones may still be at it.
  const full = { depth: 0, overrideAccess: true } as const
  const { docs } = await payload.find({ collection: locks, limit: 50, pagination: false, sort: '-createdAt', ...full, where: { and: [{ key: { like: DELETION } }, { createdAt: { less_than: new Date(Date.now() - 10 * 60_000).toISOString() } }] } })
  for (const { key } of docs as unknown as { key: string }[]) {
    const [owner, part, field, ...rest] = key.slice(DELETION.length).split(':') as [CollectionSlug, CollectionSlug, string, ...string[]]
    const id = rest.join(':')
    try {
      // When it is still there, Payload refused to delete it after all.
      if (!(await payload.count({ collection: owner, where: { id: { equals: id } }, trash: true, overrideAccess: true })).totalDocs) {
        const { errors } = await payload.delete({ collection: part, where: { [field]: { equals: id } }, ...full, ...alone(payload) })
        if (errors.length) throw new Error(errors.map(({ message }) => message).join(', '))
      }
      await release(payload, locks, { key })
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not tidy up "${part}": ${safeMessage(error)}` })
    }
  }
}
