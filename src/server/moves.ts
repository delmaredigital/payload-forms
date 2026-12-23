import { APIError, type CollectionBeforeChangeHook, type FlattenedField, type PayloadRequest, type Where } from 'payload'
import { stableStringify } from '../core/util.js'
import { fieldsIn, formMatches, locate, valueAt } from './access.js'
import type { FormsContext } from './options.js'

/** Whether someone would notice where the form belongs: it has responses, or files on their way to one. */
export async function hasResponses({ slugs, options }: FormsContext, req: PayloadRequest, id: number | string): Promise<boolean> {
  for (const collection of [slugs.responses, ...(options.uploads ? [slugs.files] : [])]) {
    if ((await req.payload.count({ collection, where: { form: { equals: id } }, req, overrideAccess: true })).totalDocs) return true
  }
  return false
}

/** The form itself, and not its latest draft. It decides who sees what belongs to it. */
export const storedForm = async ({ slugs }: FormsContext, req: PayloadRequest, id: number | string) =>
  await req.payload.findByID({ collection: slugs.forms, id, draft: false, depth: 0, disableErrors: true, showHiddenFields: true, req, overrideAccess: true }) as unknown as Record<string, unknown> | null

/** Which of these paths a change would give another value. What isn't sent stays as it is. */
export const changedIn = (paths: readonly string[], data: unknown, before: unknown, fields: readonly FlattenedField[]): string[] =>
  paths.filter((path) => { const value = valueAt(data, path, fields); return value !== undefined && stableStringify(value) !== stableStringify(valueAt(before, path, fields) ?? null) })

/**
 * Where a query says who may edit which forms, Payload asks it about the latest
 * draft before a change, and never about the result. So this makes sure that
 *
 * - someone who was only given a draft doesn't get the responses with it, and
 * - nobody puts a form where it isn't theirs, which would then send emails and
 *   create records in the name of someone else.
 *
 * It runs before anything is written: many databases can't take it back.
 */
export const keepInReach = (context: FormsContext): CollectionBeforeChangeHook => async ({ data, operation, originalDoc, overrideAccess, req }) => {
  if (operation !== 'update' || overrideAccess || !req.user) return data
  const { access, flattenedFields } = req.payload.collections[context.slugs.forms]!.config
  const id = originalDoc.id as number | string
  const where = await access.update({ req, id, data })
  if (typeof where !== 'object') return data
  if (await hasResponses(context, req, id) && !(await formMatches(context, req, id, where))) {
    throw new APIError('This form is about to move, and has responses. Someone who has access to it now has to publish it first.', 403, null, true)
  }
  const paths = fieldsIn(where)
  const changed = [...new Set([originalDoc, await storedForm(context, req, id)].flatMap((before) => changedIn(paths, data, before, flattenedFields)))]
  if (!changed.length || await meets(req, where, data, originalDoc, flattenedFields)) return data
  throw new APIError(`You can’t set ${changed.map((path) => `“${path}”`).join(', ')} to this, because the form would no longer be yours to edit.`, 403, null, true)
}

/**
 * Whether what is about to be saved meets a query. Nothing when that can't be
 * told without the database, which then counts as no.
 */
async function meets(req: PayloadRequest, where: Where, data: unknown, before: unknown, fields: readonly FlattenedField[]): Promise<boolean | undefined> {
  const results: (boolean | undefined)[] = []
  for (const [key, condition] of Object.entries(where)) {
    if (/^(and|or)$/i.test(key) && Array.isArray(condition)) {
      const parts = await Promise.all(condition.map((part) => meets(req, part, data, before, fields)))
      const either = key.toLowerCase() === 'or' && parts.length > 0
      results.push(either ? parts.includes(true) || (parts.includes(undefined) ? undefined : false) : every(parts))
    } else results.push(await fits(req, key, condition as Record<string, unknown>, data, before, fields))
  }
  return every(results)
}
const every = (results: (boolean | undefined)[]) => (results.includes(false) ? false : results.includes(undefined) ? undefined : true)

async function fits(req: PayloadRequest, path: string, condition: Record<string, unknown>, data: unknown, before: unknown, fields: readonly FlattenedField[]): Promise<boolean | undefined> {
  if (path === 'id') return compare([(before as { id: unknown }).id], condition)
  const sent = locate(data, path, fields)
  const { value, field, rest } = sent.value === undefined ? locate(before, path, fields) : sent
  const values = [value].flat().filter((one) => one !== null && one !== undefined)
  if (values.some((one) => typeof one === 'object')) return undefined
  if (!rest || rest === 'id') return compare(values, condition)
  // A field of what it points to, which is stored already.
  if ((field?.type !== 'relationship' && field?.type !== 'upload') || typeof field.relationTo !== 'string' || !values.length) return undefined
  const { totalDocs } = await req.payload.count({ collection: field.relationTo, where: { and: [{ id: { in: values } }, { [rest]: condition }] } as Where, req, overrideAccess: true })
  return totalDocs > 0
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
    case 'exists': return values.length > 0 === (wanted === true || wanted === 'true')
    case 'greater_than': return both ? value > wanted : undefined
    case 'greater_than_equal': return both ? value >= wanted : undefined
    case 'less_than': return both ? value < wanted : undefined
    case 'less_than_equal': return both ? value <= wanted : undefined
    default: return undefined
  }
}))
