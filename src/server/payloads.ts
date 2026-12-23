import * as payload from 'payload'
import type { Access, CollectionBeforeOperationHook, CollectionConfig, CollectionSlug } from 'payload'
import { oneOf } from '../core/oneOf.js'

/*
 * What Payload 3 and 4 want said differently. The rest of the plugin says the
 * same to both.
 */

/** Payload 4 calls it `createPayloadRequest`. Nothing else tells while a config is still being put together. */
const isPayload4 = !oneOf(payload, 'createLocalReq')

/** Keeps a field out of parts of the list. Payload 3 would take the `disabled` of Payload 4 for a field that isn't there at all. */
export const notIn = (...areas: ('column' | 'filter' | 'bulkEdit')[]): object => (isPayload4
  ? { disabled: Object.fromEntries(areas.map((area) => [area, true])) }
  : { ...(areas.includes('column') && { disableListColumn: true }), ...(areas.includes('filter') && { disableListFilter: true }), ...(areas.includes('bulkEdit') && { disableBulkEdit: true }) })

/** Asks a rule the way Payload does. Payload 4 also says which collection it is about. */
export const ask = (rule: Access, slug: CollectionSlug, args: Pick<Parameters<Access>[0], 'req' | 'id' | 'data'>): ReturnType<Access> => rule({ ...args, slug } as Parameters<Access>[0])

/**
 * Payload 4 writes down who created and changed a document, unless a collection
 * says no. Here that would tell which signed-in visitor sent an answer, on forms
 * that never ask who they are.
 */
export const withoutAuthors: Partial<CollectionConfig> = { authorship: false } as object

/**
 * Payload 4 keeps whether something is published for each language once a site
 * translates one of its fields, and then publishes only the language someone
 * works in. A form is one for every language, so it is published and
 * unpublished in all of them. Who asks for something else gets it.
 */
export const inEveryLanguage: CollectionBeforeOperationHook = ({ args: given, collection, operation }) => {
  const args = given as { data?: { _status?: unknown }; draft?: boolean; publishAllLocales?: boolean; unpublishAllLocales?: boolean }
  const { drafts } = collection.versions as { drafts?: { localizeStatus?: boolean } }
  if (!isPayload4 || !drafts?.localizeStatus || !args.data || args.publishAllLocales !== undefined || args.unpublishAllLocales !== undefined) return
  const update = operation === 'update' || operation === 'updateByID'
  if (args.data._status === 'published' && (update || (operation === 'create' && !args.draft))) return { ...args, draft: false, publishAllLocales: true } as never
  if (args.data._status === 'draft' && update && !args.draft) return { ...args, unpublishAllLocales: true } as never
}
