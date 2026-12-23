import type { CollectionSlug, Payload, PayloadRequest, Where } from 'payload'
import { isMongo } from './mongo.js'

/**
 * Changes one document if it still is as described. The database looks and
 * writes in one step, so of several servers trying the same, one succeeds. In a
 * transaction, the document then stays reserved until the transaction ends.
 *
 * Skips access rules and hooks: only for the plugin's own bookkeeping.
 */
export async function updateIf(payload: Payload, collection: CollectionSlug, where: Where, data: Record<string, unknown>, req?: PayloadRequest): Promise<boolean> {
  // MongoDB always works like this. The SQL databases do when asked.
  const options = isMongo(payload) ? undefined : { atomic: true }
  return Boolean(await payload.db.updateOne({ collection, where, data, ...(options && { options }), ...(req && { req }) }))
}
