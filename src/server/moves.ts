import { APIError, type CollectionBeforeChangeHook, type CollectionBeforeOperationHook, type CollectionSlug, type FlattenedField, type PayloadRequest, type Where } from 'payload'
import { isRecord, stableStringify } from '../core/util.js'
import { addedFields, byOwner, fieldsIn, formMatches, isAdminUser, locate, mayDeleteResponses, pathOf, pathsOf, valueAt } from './access.js'
import { exactly, NOTHING } from './exactly.js'
import { latestVersion } from './live.js'
import type { FormsContext } from './options.js'
import { ask } from './payloads.js'
import { isLocalized, plain } from './readable.js'

/** Whether someone would notice where the form belongs: it has responses, or files on their way to one. */
export async function hasResponses({ slugs, options }: FormsContext, req: PayloadRequest, id: number | string): Promise<boolean> {
  for (const collection of [slugs.responses, ...(options.uploads ? [slugs.files] : [])]) {
    if ((await req.payload.count({ collection, where: { form: { equals: id } }, trash: true, req, overrideAccess: true })).totalDocs) return true
  }
  return false
}

/** The form itself, and not its latest draft. It decides who sees what belongs to it. */
export const storedForm = async ({ slugs }: FormsContext, req: PayloadRequest, id: number | string, more: { fallbackLocale?: false } = {}) =>
  await req.payload.findByID({ ...more, collection: slugs.forms, id, draft: false, depth: 0, disableErrors: true, showHiddenFields: true, trash: true, req, overrideAccess: true }) as unknown as Record<string, unknown> | null

/** A form could belong to someone in one language and to someone else in another, and a change says nothing about the rest. */
export function refuseLocalized(req: PayloadRequest, paths: readonly string[], fields: readonly FlattenedField[]) {
  const localized = req.payload.config.localization && paths.find((path) => isLocalized(req.payload, path, fields))
  if (localized) throw new APIError(`“${localized}” decides who may do what with this form, so it can’t have a value for each language. Ask your developer.`, 400, null, true)
}

/** Which of these paths a change would give another value. What isn't sent stays as it is. */
export function changedIn(paths: readonly string[], data: unknown, before: unknown, fields: readonly FlattenedField[]): string[] {
  return paths.filter((path) => { const value = valueAt(data, path, fields); return value !== undefined && stableStringify(value) !== stableStringify(valueAt(before, path, fields) ?? null) })
}

/** Remembers that a version is restored, and whether as a draft. Payload says so only here. */
export const noteRestore: CollectionBeforeOperationHook = ({ args, operation, req }) => {
  if (operation === 'restoreVersion') Object.assign(req.context, { payloadFormsRestores: true, payloadFormsRestoresDraft: (args as { draft?: boolean }).draft === true })
  // A request can be used again.
  else if (operation === 'update' || operation === 'updateByID') Object.assign(req.context, { payloadFormsRestores: false, payloadFormsRestoresDraft: false })
}

/**
 * Where a query says who may edit which forms, Payload asks it about the latest
 * draft before a change, and never about the result. So this makes sure that
 *
 * - nobody gets responses by moving a form to themselves, or by publishing the
 *   move that someone else prepared, and
 * - nobody puts a form where it isn't theirs, which would then send emails and
 *   create records in the name of someone else.
 *
 * It runs before anything is written: many databases can't take it back.
 */
export const keepInReach = (context: FormsContext): CollectionBeforeChangeHook => async ({ data, operation, originalDoc, overrideAccess, req }) => {
  if (overrideAccess) return data
  const { access, flattenedFields } = req.payload.collections[context.slugs.forms]!.config
  const manage = await ask(context.options.access?.manage ?? isAdminUser, context.slugs.forms, { req })
  if (operation !== 'update') {
    // Whether it is theirs is asked once it exists. See `afterChange`.
    refuseLocalized(req, [manage, await ask(access.create, context.slugs.forms, { req, data }), await ask(access.update, context.slugs.forms, { req })].flatMap((query) => (isRecord(query) ? fieldsIn(query as Where) : [])), flattenedFields)
    return data
  }
  const id = originalDoc.id as number | string
  // Payload asked before, but a rule can look at the form or at what is sent. A published version that is restored
  // as a draft still says that it is published here.
  const result = req.context.payloadFormsRestoresDraft ? { ...data, _status: 'draft' } : data
  let allowed = await ask(access.update, context.slugs.forms, { req, id, data: result })
  // Payload has filled in everything that wasn't sent. A rule that looks at which fields someone changes has to
  // see only those. Of a version that is restored, Payload's own check saw nothing, so there the full one counts.
  if (!allowed && !req.context.payloadFormsRestores) allowed = await ask(access.update, context.slugs.forms, { req, id, data: changesTo(originalDoc, result) })
  if (!allowed) throw new APIError('You can’t make this change to the form.', 403, null, true)
  // `access.manage` decides who gets the responses, also when a site lets more people edit its forms.
  const queries = [manage, allowed].filter((query): query is Where => isRecord(query))
  // For someone who can't see what is sent to this form, no query says which fields decide who can. It could be any that the site added,
  // or who made the form. Payload never changes that by itself.
  const sees = isRecord(manage) ? await formMatches(context, req, id, byOwner(manage as Where)) : manage
  const added = sees ? [] : ['createdBy', ...addedFields({ flattenedFields }, context.fields.get(context.slugs.forms))]
  const others = pathsOf(flattenedFields.filter(({ name }) => added.includes(name)))
  if (!queries.length && !others.length) return data
  const where: Where = { and: queries }
  // Whether it is a draft isn't about where it belongs.
  const deciding = fieldsIn(where).filter((path) => path !== '_status')
  refuseLocalized(req, deciding, flattenedFields)
  const paths = [...new Set([...deciding, ...others])]
  const stored = await storedForm(context, req, id)
  // Also what the latest draft says already: publishing is what makes it count.
  const changed = [...new Set([originalDoc, stored].flatMap((before) => changedIn(paths, data, before, flattenedFields)))]
  if (!changed.length) return data
  const change = { context, req, id, data: result, before: originalDoc, stored, fields: flattenedFields }
  // Taking back a move that was never published leaves the responses where they are.
  if (!changedIn(paths, data, stored, flattenedFields).length || !(await hasResponses(context, req, id))) {
    if (await meets(change, where)) return data
  } else {
    // Those who move responses have to be allowed to see them, here and there. `others`
    // are only there for someone who isn't.
    let given = changedIn(others, data, stored, flattenedFields)
    // What isn't translated can come with the text of another language, or without. Neither is a change.
    if (given.length && req.payload.config.localization) given = changedIn(given, data, await storedForm(context, req, id, { fallbackLocale: false }), flattenedFields)
    if (given.length || !(await meets({ ...change, data: stored, before: stored }, byOwner(where)))) {
      throw new APIError('This form has responses, so only someone who has access to them now can move it.', 403, null, true)
    }
    if (await meets(change, byOwner(where))) return data
  }
  throw new APIError(`You can’t set ${changed.map((path) => `“${path}”`).join(', ')} to this, because the form would no longer be yours to edit.`, 403, null, true)
}

/**
 * Keeping responses for a shorter time deletes them, so it takes someone who
 * may do that. Only publishing makes it count. It is compared with what was
 * published last, because that is what the cleanup goes by.
 */
export const keepResponses = (context: FormsContext): CollectionBeforeChangeHook => async ({ data, operation, originalDoc, overrideAccess, req }) => {
  if (operation !== 'update' || overrideAccess || data._status === 'draft' || req.context.payloadFormsRestoresDraft) return data
  const id = originalDoc.id as number | string
  const days = (data.keepDays === undefined ? originalDoc.keepDays : data.keepDays) as number | null | undefined
  if (!days) return data
  await refuseShorter(context, req, id, days, (await latestVersion(context, req.payload, id, req))?.keepDays)
  return data
}

/** Always says whether it is a draft: a rule about drafts counts also when that stays the same. */
const changesTo = (before: Record<string, unknown>, data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([key, value]) =>
  value !== undefined && !['id', 'createdAt', 'updatedAt'].includes(key) && (key === '_status' || stableStringify(value) !== stableStringify(before[key] ?? null))))

/** Asked before the form is saved, and again where it starts to count: what is a draft can differ per language. */
export async function refuseShorter(context: FormsContext, req: PayloadRequest, id: number | string, days: number | null | undefined, live: number | null | undefined) {
  if (!days || (live && days >= live) || await mayDeleteResponses(context, req, id)) return
  throw new APIError(`Deleting responses after ${days} ${days === 1 ? 'day' : 'days'} takes someone who may delete them.`, 403, null, true)
}

/** Puts a condition on something else than it was written for. Everything it says is kept, at any depth. */
const rewrite = (where: Where, rename: (key: string) => string): Where => Object.fromEntries(Object.entries(where).map(([key, value]) =>
  (/^(and|or)$/i.test(key) && Array.isArray(value) ? [key, value.map((part) => rewrite(part, rename))] : [rename(key), value]))) as Where

interface Change { context: FormsContext; req: PayloadRequest; id: number | string; data: unknown; before: unknown; stored: unknown; fields: readonly FlattenedField[] }

/**
 * Whether what is about to be saved meets a query. The database answers for
 * everything that stays as it is. Nothing when a new value can't be judged
 * without it, which then counts as no.
 */
async function meets(change: Change, where: Where): Promise<boolean | undefined> {
  const results: (boolean | undefined)[] = []
  for (const [key, condition] of Object.entries(where)) {
    if (/^(and|or)$/i.test(key) && Array.isArray(condition)) {
      const parts: (boolean | undefined)[] = []
      // One after the other: MongoDB doesn't support more at once in a transaction.
      for (const part of condition) parts.push(isRecord(part) && await meets(change, part as Where))
      results.push(key.toLowerCase() === 'or' ? parts.includes(true) || (parts.includes(undefined) ? undefined : false) : every(parts))
    } else results.push(await fits(change, key, condition as Record<string, unknown>))
  }
  return every(results)
}
const every = (results: (boolean | undefined)[]) => (results.includes(false) ? false : results.includes(undefined) ? undefined : true)

async function fits({ context, req, id, data, before, stored, fields }: Change, key: string, condition: Record<string, unknown>): Promise<boolean | undefined> {
  const path = pathOf(key)
  // The one it will have, as with everything else.
  if (path === '_status') return compare([valueAt(data, path, fields) ?? valueAt(before, path, fields)], condition)
  const wanted = await exactly(req, context.slugs.forms, { [key]: condition } as Where)
  if (wanted === NOTHING) return false
  const sent = locate(data, path, fields)
  const { value, field, rest } = sent.value === undefined ? locate(before, path, fields) : sent
  const same = (doc: unknown) => stableStringify(value ?? null) === stableStringify(valueAt(doc, path, fields) ?? null)
  if (path === 'id' || same(stored)) return formMatches(context, req, id, { [key]: condition } as Where)
  if (same(before)) {
    const { totalDocs } = await req.payload.countVersions({ collection: context.slugs.forms, where: { and: [{ parent: { equals: id } }, { latest: { equals: true } }, rewrite(wanted, (name) => (name === 'id' ? name : `version.${name}`))] }, req, overrideAccess: true })
    return totalDocs > 0
  }
  const values = field && await asStored(req, field, value)
  if (!values) return undefined
  if (!rest || rest === 'id') return compare(values, Object.fromEntries(Object.entries(condition).map(([operator, one]) => [operator, plain(field, operator, one)])))
  // A field of what it points to, which is stored already.
  if (!('relationTo' in field) || typeof field.relationTo !== 'string' || !values.length) return undefined
  const { totalDocs } = await req.payload.count({ collection: field.relationTo as CollectionSlug, where: { and: [{ id: { in: values } }, await exactly(req, field.relationTo as CollectionSlug, { [rest]: condition } as Where)] }, req, overrideAccess: true })
  return totalDocs > 0
}

/** The same, with the ids of what is there: a database can take several spellings of one, such as a UUID in capitals. */
async function asStored(req: PayloadRequest, field: FlattenedField, value: unknown): Promise<unknown[] | undefined> {
  const values = storable(req, field, value)
  if (!values?.length || !('relationTo' in field)) return values
  const { docs } = await req.payload.find({ collection: field.relationTo as CollectionSlug, where: { id: { in: values } }, depth: 0, pagination: false, select: {}, trash: true, req, overrideAccess: true })
  return docs.length === new Set(values.map(String)).size ? docs.map(({ id }) => id) : undefined
}

/** The values as they will be stored, or nothing when the database could still make something else of them: drafts aren't validated. */
function storable({ payload }: PayloadRequest, field: FlattenedField, value: unknown): unknown[] | undefined {
  const many = 'hasMany' in field && field.hasMany === true
  if (value !== null && value !== undefined && Array.isArray(value) !== many) return undefined
  const values = [value].flat().filter((one) => one !== null && one !== undefined)
  const kind = () => {
    switch (field.type) {
      case 'number': return 'number'
      case 'checkbox': return 'boolean'
      case 'text': case 'textarea': case 'email': case 'select': case 'radio': return 'string'
      case 'relationship': case 'upload':
        if (typeof field.relationTo !== 'string') return undefined
        return (payload.collections[field.relationTo]?.customIDType ?? payload.db.defaultIDType) === 'number' ? 'id' : 'string'
      default: return undefined
    }
  }
  const wanted = kind()
  const fine = (one: unknown) => (wanted === 'id' ? typeof one === 'number' || (typeof one === 'string' && String(Number(one)) === one) : typeof one === wanted)
  return wanted && values.every(fine) ? values : undefined
}

const compare = (values: unknown[], condition: Record<string, unknown>): boolean | undefined => every(Object.entries(condition).map(([operator, wanted]) => {
  const among = (list: unknown[]) => values.some((value) => list.some((one) => String(one) === String(value)))
  const equal = () => (wanted === null || wanted === undefined ? !values.length : among([wanted]))
  const [value] = values
  const both = values.length === 1 && typeof value === 'number' && typeof wanted === 'number'
  switch (operator) {
    case 'equals': return equal()
    case 'not_equals': return !equal()
    case 'in': return Array.isArray(wanted) ? among(wanted) : undefined
    case 'not_in': return Array.isArray(wanted) ? !among(wanted) : undefined
    case 'exists': return values.length > 0 === wanted
    case 'greater_than': return both ? value > wanted : undefined
    case 'greater_than_equal': return both ? value >= wanted : undefined
    case 'less_than': return both ? value < wanted : undefined
    case 'less_than_equal': return both ? value <= wanted : undefined
    default: return undefined
  }
}))
