import type { CollectionConfig, CollectionSlug, Payload, PayloadRequest } from 'payload'

/** How long someone may work on something before others may take over. */
export const CLAIM_MINUTES = 10

/**
 * Makes sure something happens once, also with several servers: the database
 * lets only one of them store the same key.
 */
export async function claim(payload: Payload, collection: CollectionSlug, key: string, req?: PayloadRequest): Promise<boolean> {
  // Whoever claimed it this long ago has stopped halfway.
  await payload.db.deleteMany({ collection, where: { and: [{ key: { equals: key } }, { createdAt: { less_than: new Date(Date.now() - CLAIM_MINUTES * 60_000).toISOString() } }] }, ...(req && { req }) })
  try {
    // Nobody may use this collection directly.
    await payload.create({ collection, data: { key } as never, depth: 0, overrideAccess: true, ...(req && { req }) })
    return true
  } catch (error) {
    // What Payload makes of a unique index that was hit.
    if (error instanceof Error && error.name === 'ValidationError') return false
    throw error
  }
}
export const release = (payload: Payload, collection: CollectionSlug, where: { key: string } | { olderThan: Date }) =>
  payload.db.deleteMany({ collection, where: 'key' in where ? { key: { equals: where.key } } : { createdAt: { less_than: where.olderThan.toISOString() } } })

const nobody = () => false
export const lockCollection = (slug: string): CollectionConfig => ({
  slug,
  labels: { singular: 'Form lock', plural: 'Form locks' },
  admin: { hidden: true },
  access: { create: nobody, read: nobody, update: nobody, delete: nobody },
  versions: false,
  lockDocuments: false,
  fields: [{ name: 'key', type: 'text', required: true, unique: true }],
})
