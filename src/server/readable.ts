import type { CollectionSlug, FlattenedField, Payload } from 'payload'
import * as shared from 'payload/shared'
import { isRecord } from '../core/util.js'
import { isMongo } from './mongo.js'

/*
 * What Payload can't read in a condition. It doesn't say so: it leaves the
 * condition out, or looks for documents without a value instead.
 */

const LISTS = ['in', 'not_in', 'all']
/** Operators that take a condition on what a relationship points to. Payload 4 has more of them. */
const NESTED = (shared as { hasManyRelationshipOperatorSet?: ReadonlySet<string> }).hasManyRelationshipOperatorSet ?? new Set(['contains'])

/** Throws when a condition has no operator, or one that isn't there. */
export function assertOperators(condition: unknown): asserts condition is Record<string, unknown> {
  if (!isRecord(condition) || !Object.keys(condition).length) throw new Error('it has no operator')
  for (const operator of Object.keys(condition)) if (!shared.validOperatorSet.has(operator as never)) throw new Error(`there is no operator "${operator}"`)
}

/** The collection that a condition as a value is about, such as `{ contains: { name: { equals: 'A' } } }`. */
export function nestedIn(field: FlattenedField | undefined, operator: string, value: unknown): CollectionSlug | undefined {
  if (!field || !shared.isNestedRelationshipQuery(value) || !NESTED.has(operator)) return
  if (field.type === 'join') return operator === 'contains' && typeof field.collection === 'string' ? field.collection : undefined
  if ((field.type !== 'relationship' && field.type !== 'upload') || typeof field.relationTo !== 'string') return
  return operator === 'contains' || field.hasMany ? field.relationTo : undefined
}

/** Throws when no document could have this value. `of` is the collection whose id it is, for a field that is one. */
export function assertValue(payload: Payload, field: FlattenedField | undefined, operator: string, value: unknown, of?: CollectionSlug) {
  if (operator === 'exists') {
    if (![true, false, 'true', 'false'].includes(value as never)) throw new Error('"exists" is true or false')
    return
  }
  if (LISTS.includes(operator) && !Array.isArray(value) && !['string', 'number'].includes(typeof value)) throw new Error(`"${operator}" needs a list`)
  if (operator === 'contains' && Array.isArray(value) && !value.length) throw new Error('"contains" needs a value')
  // SQLite takes a list for yes.
  if (Array.isArray(value) && !LISTS.includes(operator) && ['checkbox', 'number', 'date'].includes(field?.type ?? '')) throw new Error(`"${operator}" takes one value here`)
  const values: unknown[] = Array.isArray(value) ? value : LISTS.includes(operator) && typeof value === 'string' ? value.split(',') : [value]
  const partOfText = ['like', 'not_like', 'contains'].includes(operator)
  for (const one of values) if (one !== null && !(isValue(one) && canBe(payload, field, one, of, partOfText))) throw new Error(`"${operator}" has a value that can’t be one of this field`)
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
      // Payload reads the text as an empty one.
      if (one === 'null') return true
      if (typeof field.relationTo === 'string') return canBeId(payload, field.relationTo, one)
      if (shared.isNestedRelationshipQuery(one)) { const { relationTo, value } = one as { relationTo?: unknown; value?: unknown }; return field.relationTo.includes(relationTo as never) && canBeId(payload, relationTo as CollectionSlug, value) }
      return field.relationTo.some((to) => to === one || canBeId(payload, to, one))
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
