import type { CollectionSlug, FlattenedBlock, FlattenedField, Payload } from 'payload'
import * as shared from 'payload/shared'
import { oneOf } from '../core/oneOf.js'
import { isRecord } from '../core/util.js'
import { isMongo } from './mongo.js'

/*
 * What Payload can't read in a condition. It doesn't say so: it leaves the
 * condition out, or looks for documents without a value instead.
 */

const LISTS = ['in', 'not_in', 'all']
/** Operators that take a condition on what a relationship points to. Payload 4 has more of them. */
const NESTED = oneOf<ReadonlySet<string>>(shared, 'hasManyRelationshipOperatorSet') ?? new Set(['contains'])

/** Throws when a condition has no operator, or one that isn't there. */
export function assertOperators(condition: unknown): asserts condition is Record<string, unknown> {
  if (!isRecord(condition) || !Object.keys(condition).length) throw new Error('it has no operator')
  // Payload counts without the rest of the rule when it sees this one, and leaves it out when it has no distance.
  if ('near' in condition) throw new Error('"near" doesn’t work here')
  for (const operator of Object.keys(condition)) if (!shared.validOperatorSet.has(operator as never)) throw new Error(`there is no operator "${operator}"`)
}

/** The collection that a condition as a value is about, such as `{ contains: { name: { equals: 'A' } } }`. */
export function nestedIn(field: FlattenedField | undefined, operator: string, value: unknown): CollectionSlug | undefined {
  if (!field || !shared.isNestedRelationshipQuery(value) || !NESTED.has(operator)) return
  if (field.type === 'join') return operator === 'contains' && typeof field.collection === 'string' ? field.collection : undefined
  if ((field.type !== 'relationship' && field.type !== 'upload') || typeof field.relationTo !== 'string') return
  return operator === 'contains' || field.hasMany ? field.relationTo : undefined
}

const isRelated = (field: FlattenedField | undefined) => field?.type === 'relationship' || field?.type === 'upload'
/** The value as the databases take it. A relationship can have been read with what it points to, which is its id here. */
export function plain(field: FlattenedField, operator: string, value: unknown, of?: CollectionSlug): unknown {
  // Some look only for `true` inside JSON, and take the text for the opposite.
  if (operator === 'exists') return value === 'true' || (value === 'false' ? false : value)
  if (!of && !isRelated(field)) return value
  const idOf = (one: unknown) => (isRecord(one) && ['string', 'number'].includes(typeof one.id) ? one.id : one)
  return Array.isArray(value) ? value.map(idOf) : idOf(value)
}

/** Throws when no document could have this value. `path` is where the field is, and `of` the collection whose id it is, for a field that is one. */
export function assertValue(payload: Payload, field: FlattenedField | undefined, path: string, operator: string, value: unknown, of?: CollectionSlug) {
  // Which block it is, or which collection a relationship points to. The databases get everything else about it wrong, each in its own way.
  const to = field && 'relationTo' in field && Array.isArray(field.relationTo) && path.endsWith('.relationTo') ? field.relationTo : undefined
  if (to || field?.name === 'blockType') {
    if (operator !== 'equals' || typeof value !== 'string' || (to && !to.includes(value as never))) throw new Error('it can only be equal to one that is there')
    return
  }
  if (operator === 'exists') {
    if (typeof value !== 'boolean') throw new Error('"exists" is true or false')
    return
  }
  if (LISTS.includes(operator) && !Array.isArray(value) && !['string', 'number'].includes(typeof value)) throw new Error(`"${operator}" needs a list`)
  if (operator === 'contains' && Array.isArray(value) && !value.length) throw new Error('"contains" needs a value')
  // SQLite takes a list for yes.
  if (Array.isArray(value) && !LISTS.includes(operator) && ['checkbox', 'number', 'date'].includes(field?.type ?? '')) throw new Error(`"${operator}" takes one value here`)
  const values: unknown[] = Array.isArray(value) ? value : LISTS.includes(operator) && typeof value === 'string' ? value.split(',') : [value]
  const partOfText = ['like', 'not_like', 'contains'].includes(operator)
  // Nothing is neither more nor less than something, but MongoDB finds what has no value. Lists of relationships leave it out.
  const mayBeNull = ['equals', 'not_equals'].includes(operator) || (['in', 'not_in'].includes(operator) && !isRelated(field))
  for (const one of values) if (one === null ? !mayBeNull : !(isValue(one) && canBe(payload, field, one, of, partOfText))) throw new Error(`"${operator}" has a value that can’t be one of this field`)
}

const isValue = (one: unknown) => one !== undefined && !Number.isNaN(one instanceof Date ? one.getTime() : one)
const isNumber = (one: unknown) => typeof one === 'number' || typeof one === 'bigint' || (typeof one === 'string' && one.trim() !== '' && Number.isFinite(Number(one)))

function canBe(payload: Payload, field: FlattenedField | undefined, one: unknown, of: CollectionSlug | undefined, partOfText: boolean): boolean {
  if (of) return canBeId(payload, of, one)
  switch (field?.type) {
    case 'number': return isNumber(one)
    case 'date': return one instanceof Date || typeof one === 'number' || (typeof one === 'string' && (partOfText || one === 'null' || !Number.isNaN(Date.parse(one))))
    case 'checkbox': return typeof one === 'boolean' || /^(true|false|0|1)$/i.test(String(one))
    case 'relationship': case 'upload': {
      if (typeof field.relationTo === 'string') return canBeId(payload, field.relationTo, one)
      if (shared.isNestedRelationshipQuery(one)) { const { relationTo, value } = one as { relationTo?: unknown; value?: unknown }; return field.relationTo.includes(relationTo as never) && canBeId(payload, relationTo as CollectionSlug, value) }
      return field.relationTo.some((to) => canBeId(payload, to, one))
    }
    case 'text': case 'textarea': case 'email': case 'code': case 'select': case 'radio': return !Array.isArray(one) && !shared.isNestedRelationshipQuery(one)
    default: return true
  }
}

function canBeId(payload: Payload, collection: CollectionSlug, one: unknown): boolean {
  const custom = payload.collections[collection]?.customIDType
  if ((custom ?? payload.db.defaultIDType) === 'number') return isNumber(one)
  if (custom) return typeof one === 'string' || typeof one === 'number'
  return (isMongo(payload) ? /^[\da-f]{24}$/i : /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i).test(String(one))
}

/** Whether a path leads through something that has a value per language. */
export function isLocalized({ blocks }: Payload, path: string, fields: readonly FlattenedField[]): boolean {
  let inside: readonly FlattenedField[] = fields
  for (const part of path.split('.')) {
    const found = inside.filter(({ name }) => name === part)
    if (found.some((field) => 'localized' in field && field.localized)) return true
    // Blocks can each have a field of that name.
    inside = found.flatMap((field) => (field.type === 'blocks' ? ((field as { blockReferences?: typeof field.blocks }).blockReferences ?? field.blocks).flatMap((block) => (typeof block === 'string' ? blocks[block as never] as unknown as FlattenedBlock : block).flattenedFields) : 'flattenedFields' in field ? field.flattenedFields : []))
  }
  return false
}
