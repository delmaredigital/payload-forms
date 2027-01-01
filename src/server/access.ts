import type { Access, CollectionConfig, CollectionSlug, FlattenedField, PayloadRequest, SanitizedCollectionConfig, Where } from 'payload'
import { isRecord } from '../core/util.js'
import { exactly } from './exactly.js'
import type { FormsContext } from './options.js'
import { ask } from './payloads.js'

/** Sites often have customer logins too, so being signed in is not enough. */
export const isAdminUser: Access = async ({ req }) => {
  const { user, payload } = req
  if (!user || user.collection !== payload.config.admin.user) return false
  // Some sites keep customers and staff in one collection, and say here who gets into the admin.
  const enter = payload.collections[user.collection as CollectionSlug]?.config.access.admin
  return enter ? Boolean(await ask(enter as Access, user.collection as CollectionSlug, { req })) : true
}

/**
 * The same condition, where being a draft counts for nothing. Whoever may open
 * drafts may work on a form, but that says nothing about who gets what visitors
 * sent. It also changes all the time: anyone who may edit a form can unpublish it.
 */
export const byOwner = (where: Where): Where => ({ and: Object.entries(where).map(([key, value]) =>
  (key === '_status' ? { id: { in: [] } } : { [key]: /^(and|or)$/i.test(key) && Array.isArray(value) ? value.map((part) => (isRecord(part) ? byOwner(part as Where) : part)) : value }) as Where) })

/**
 * Turns a condition on forms into one on what belongs to them. `link` is what
 * points to the form there. In Payload's own history of a form, that is
 * `parent`. So it asks the form and not what the form was back then: a form
 * that moved to another team takes its history along.
 *
 * The forms are asked first, and not through the relationship. There, "not"
 * means something else for a field with several values, and what has no form
 * counts as a form without values.
 */
export async function ofForm({ slugs }: FormsContext, req: PayloadRequest, wheres: Where[], link = 'form'): Promise<Where> {
  let ids: (number | string)[] | undefined
  // One after the other: Payload can't ask twice about a field in a block. One list in the end, because databases limit how much a query can hold.
  for (const where of wheres) {
    const { docs } = await req.payload.find({ collection: slugs.forms, where: await exactly(req, slugs.forms, where), select: {}, depth: 0, pagination: false, trash: true, overrideAccess: true, req })
    const found = new Set(docs.map((doc) => (doc as { id: number | string }).id))
    ids = ids ? ids.filter((id) => found.has(id)) : [...found]
  }
  return { [link]: { in: ids } }
}

/**
 * What belongs to a form is open to those who may do the same with the form.
 * It asks the finished collection, so rules count whoever added them: the
 * plugin's options, the site, or a plugin that keeps tenants apart. These are
 * the conditions a form has to meet, all of them, or `false` for none at all.
 *
 * `access.manage` always counts as well. A site can let everyone read its
 * forms, and that must never open the responses.
 */
async function rulesOf({ options, slugs }: FormsContext, operation: 'read' | 'update' | 'delete', req: PayloadRequest): Promise<Where[] | false> {
  const wheres: Where[] = []
  // Without an id: it would be the one of the response, and not of the form.
  for (const rule of [options.access?.manage ?? isAdminUser, req.payload.collections[slugs.forms]!.config.access[operation]]) {
    const allowed = await ask(rule, slugs.forms, { req })
    if (!allowed) return false
    if (typeof allowed === 'object') wheres.push(allowed)
  }
  return wheres
}
export const likeForm = (context: FormsContext, operation: 'read' | 'update' | 'delete'): Access => async ({ req }) => {
  const wheres = await rulesOf(context, operation, req)
  return wheres && (!wheres.length || ofForm(context, req, wheres.map(byOwner)))
}
/** The history of a form, for those who may read the form. */
export const readHistory = (context: FormsContext): Access => async ({ req }) => {
  const wheres = await rulesOf(context, 'read', req)
  return wheres && (!wheres.length || ofForm(context, req, wheres, 'parent'))
}
/**
 * Whether someone may read the responses to this form, also when there are none
 * to ask about yet. A site's own rule for responses counts on top: see `insights.ts`.
 */
export async function mayReadLike(context: FormsContext, req: PayloadRequest, id: number | string): Promise<boolean> {
  const wheres = await rulesOf(context, 'read', req)
  if (!wheres) return false
  for (const where of wheres.length ? wheres : [{}]) if (!(await formMatches(context, req, id, byOwner(where)))) return false
  return true
}
/** Whether someone may delete all responses of this form. It asks the responses, because a site can have its own rule for them. */
export async function mayDeleteResponses({ slugs }: FormsContext, req: PayloadRequest, id: number | string): Promise<boolean> {
  const allowed = await ask(req.payload.collections[slugs.responses]!.config.access.delete, slugs.responses, { req })
  if (allowed === true) return true
  const { docs } = await req.payload.find({ collection: slugs.responses, where: { form: { equals: id } }, depth: 0, pagination: false, select: {}, req, overrideAccess: true })
  if (!allowed) return !docs.length
  const rule = await exactly(req, slugs.responses, allowed)
  // Asked about exactly these, because a new one can come in at any moment.
  for (let from = 0; from < docs.length; from += 500) {
    const ids = docs.slice(from, from + 500).map((doc) => (doc as { id: number | string }).id)
    const { totalDocs } = await req.payload.count({ collection: slugs.responses, where: { and: [{ id: { in: ids } }, rule] }, req, overrideAccess: true })
    if (totalDocs !== ids.length) return false
  }
  return true
}
/** Whether a user may see a document of another collection. Its rule is the site's own. */
export async function maySee(req: PayloadRequest, collection: CollectionSlug, id: number | string): Promise<boolean> {
  const allowed = await ask(req.payload.collections[collection]!.config.access.read, collection, { req, id })
  if (!allowed) return false
  const { totalDocs } = await req.payload.count({ collection, where: { and: [{ id: { equals: id } }, ...(typeof allowed === 'object' ? [await exactly(req, collection, allowed)] : [])] }, req, overrideAccess: true })
  return totalDocs > 0
}
/** The rules of a finished collection, `overrides` included. Payload would leave out a part of some: see `exactly.ts`. */
export const exactRules = (collection: CollectionConfig): CollectionConfig => ({
  ...collection,
  access: Object.fromEntries(Object.entries(collection.access ?? {}).map(([operation, rule]) => [operation, operation === 'admin' ? rule : async (args: Parameters<Access>[0]) => {
    const allowed = await (rule as Access)(args)
    return typeof allowed === 'object' && allowed ? exactly(args.req, collection.slug as CollectionSlug, allowed, { history: operation === 'readVersions' }) : allowed
  }])),
})

/** Whether a form meets a condition. The condition is the site's own, so it may use any field. */
export async function formMatches({ slugs }: FormsContext, req: Pick<PayloadRequest, 'payload'> | PayloadRequest, id: number | string, where: Where): Promise<boolean> {
  const { totalDocs } = await req.payload.count({ collection: slugs.forms, where: { and: [{ id: { equals: id } }, await exactly(req, slugs.forms, where)] }, trash: true, overrideAccess: true, ...('context' in req && { req }) })
  return totalDocs > 0
}

/** The fields of a form that a condition looks at, such as `tenant` or `place.city`. */
export const fieldsIn = (where: Where): string[] => [...new Set(Object.entries(where).flatMap(([key, value]) =>
  (/^(and|or)$/i.test(key) && Array.isArray(value) ? value.filter(isRecord).flatMap((part) => fieldsIn(part as Where)) : [pathOf(key)])))].filter((path) => path !== 'id')
/** Payload takes both spellings. */
export const pathOf = (key: string): string => key.replaceAll('__', '.')

/**
 * What is at a path, as far as it is part of the form: a relationship ends it.
 * The site's fields say where that is, and never what someone sent. `rest` is
 * what is left of the path then.
 */
export function locate(doc: unknown, path: string, fields: readonly FlattenedField[]): { value: unknown; field?: FlattenedField; rest: string } {
  const parts = path.split('.')
  let value = doc
  let field: FlattenedField | undefined
  let inside: readonly FlattenedField[] | undefined = fields
  while (inside && parts.length) {
    const part = parts.shift()!
    field = inside.find(({ name }) => name === part)
    value = isRecord(value) ? value[part] : undefined
    inside = field && (field.type === 'group' || field.type === 'tab') ? field.flattenedFields : undefined
  }
  return { value, field, rest: parts.join('.') }
}
export const valueAt = (doc: unknown, path: string, fields: readonly FlattenedField[]): unknown => locate(doc, path, fields).value

/** Every field with a value of its own, those in groups by their path. */
export const pathsOf = (fields: readonly FlattenedField[]): string[] =>
  fields.flatMap((field) => (field.type === 'group' || field.type === 'tab' ? pathsOf(field.flattenedFields).map((path) => `${field.name}.${path}`) : [field.name]))

const PAYLOADS = new Set(['id', 'createdAt', 'updatedAt', 'deletedAt', 'createdBy', 'updatedBy', '_status'])
/** The fields a site or another plugin added to a collection. `own` are the plugin's. */
export const addedFields = ({ flattenedFields }: Pick<SanitizedCollectionConfig, 'flattenedFields'>, own: ReadonlySet<string> = new Set()): string[] =>
  // Also those inside rows, collapsibles and tabs.
  flattenedFields.flatMap((field) => (!own.has(field.name) && !PAYLOADS.has(field.name) ? [field.name] : []))
