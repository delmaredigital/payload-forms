import type { CollectionConfig, CollectionSlug, Payload, PayloadRequest } from 'payload'
import { isConflict } from './mongo.js'
import { withoutAuthors } from './payloads.js'

/** How notes about a deletion start. They stay until it is finished: see `deletions.ts`. */
export const DELETION = 'gone:'
/** How notes start that say a paid response was deleted. */
export const DELETED = 'paid:'
/** After this, whoever claimed something has stopped halfway. */
const CLAIM_MINUTES = 10

/**
 * Makes sure something happens once, also with several servers: the database
 * lets only one of them store the same key.
 */
export async function claim(payload: Payload, collection: CollectionSlug, key: string, req?: PayloadRequest): Promise<boolean> {
  try {
    await payload.db.deleteMany({ collection, where: { and: [{ key: { equals: key } }, { createdAt: { less_than: new Date(Date.now() - CLAIM_MINUTES * 60_000).toISOString() } }] }, ...(req && { req }) })
    // Nobody may use this collection directly.
    await payload.create({ collection, data: { key } as never, depth: 0, overrideAccess: true, ...(req && { req }) })
    return true
  } catch (error) {
    // What Payload makes of a unique index that was hit. In a transaction on MongoDB, it is a conflict while the other one isn't done.
    if (error instanceof Error && (error.name === 'ValidationError' || isConflict(error))) return false
    throw error
  }
}
export const release = (payload: Payload, collection: CollectionSlug, where: { key: string } | { olderThan: Date }) =>
  payload.db.deleteMany({ collection, where: 'key' in where ? { key: { equals: where.key } } : { and: [{ createdAt: { less_than: where.olderThan.toISOString() } }, { key: { not_like: DELETION } }] } })

/** Whether there is such a note. */
export const hasNote = async (payload: Payload, collection: CollectionSlug, key: string, req?: PayloadRequest): Promise<boolean> =>
  (await payload.count({ collection, where: { key: { equals: key } }, overrideAccess: true, ...(req && { req }) })).totalDocs > 0
/** Leaves a note that stays for some days. It is dated ahead, because the tasks delete what is older than a day. */
export async function leaveNote(payload: Payload, collection: CollectionSlug, key: string, days: number, req: PayloadRequest): Promise<void> {
  if (await hasNote(payload, collection, key, req)) return
  await payload.create({ collection, data: { key, createdAt: new Date(Date.now() + days * 86_400_000).toISOString() } as never, depth: 0, overrideAccess: true, req })
}

const nobody = () => false
export const lockCollection = (slug: string): CollectionConfig => ({
  slug,
  labels: { singular: 'Form lock', plural: 'Form locks' },
  admin: { hidden: true },
  access: { create: nobody, read: nobody, update: nobody, delete: nobody },
  versions: false,
  ...withoutAuthors,
  lockDocuments: false,
  fields: [{ name: 'key', type: 'text', required: true, unique: true }],
})
