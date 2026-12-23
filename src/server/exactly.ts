import { buildVersionCollectionFields, getLocalizedPaths, type CollectionSlug, type Payload, type PayloadRequest, type Where } from 'payload'
import { validOperatorSet } from 'payload/shared'
import { isRecord } from '../core/util.js'
import { safeMessage } from './log.js'
import { isMongo } from './mongo.js'

/*
 * Payload leaves out conditions it can't read, such as an operator it doesn't
 * know or `{ tenant: { in: undefined } }`. What is left of a rule is then met by
 * more than it should be, or by everything. What it would leave out is met by
 * nothing here. There is no "not" around other conditions, so that never lets
 * anyone see more.
 *
 * Its adapter for MongoDB leaves out more, such as `exists` through a
 * relationship: `{ 'tenant.name': { exists: false } }`. So there, a relationship
 * is followed here, one after the other, and the adapter is asked what it makes
 * of the rest.
 */

const NOTHING: Where = { id: { in: [] } }
/** A request, or only Payload where there is none. */
type Asked = PayloadRequest | { payload: Payload }
const localeOf = (asked: Asked) => ('locale' in asked && asked.locale) || undefined
type Build = (args: { payload: Payload; locale?: string; where: Where }) => Promise<Record<string, unknown>>

/** The same condition on a collection, or on Payload's history of it, in a way that the database gets all of it. */
export async function exactly(asked: Asked, collection: CollectionSlug, where: Where, history = false): Promise<Where> {
  const parts: Where[] = []
  // One after the other: MongoDB doesn't support more at once in a transaction.
  for (const [key, condition] of Object.entries(where)) {
    if (/^(and|or)$/i.test(key) && Array.isArray(condition)) {
      const inside: Where[] = []
      for (const part of condition) inside.push(await exactly(asked, collection, part, history))
      parts.push({ [key.toLowerCase()]: inside })
    } else parts.push(await one(asked, collection, key, condition, history))
  }
  return parts.length === 1 ? parts[0]! : parts.length ? { and: parts } : {}
}

async function one(asked: Asked, collection: CollectionSlug, key: string, condition: unknown, history: boolean): Promise<Where> {
  const { payload } = asked
  try {
    assertReadable(condition)
    // One operator each: the SQL databases stop after some, such as `not_equals`, and leave out those that come after it.
    const single = Object.entries(condition).map(([operator, value]) => ({ [key]: { [operator]: value } }) as Where)
    const each = single.length > 1 ? { and: single } : single[0]!
    if (!isMongo(payload)) return each
    const through = follow(asked, collection, key.replaceAll('__', '.'), history)
    if (!through) {
      for (const where of single) await keeps(asked, collection, where, history)
      return each
    }
    // Everything at once, so that one document has to meet all of it.
    const { docs } = await payload.db.find<{ id: number | string }>({ collection: through.to, where: await exactly(asked, through.to, { [through.rest]: condition } as Where), limit: 0, pagination: false, ...('context' in asked && { req: asked }) })
    return { [through.link]: { in: docs.map(({ id }) => id) } }
  } catch (error) {
    payload.logger.error({ msg: `[payload-forms] a condition on "${key}" of "${collection}" counts as not met, because the database can’t be asked about it: ${safeMessage(error)}` })
    return NOTHING
  }
}

const LISTS = ['in', 'not_in', 'all']
/** Throws when every database would leave a part of it out. */
function assertReadable(condition: unknown): asserts condition is Record<string, unknown> {
  if (!isRecord(condition) || !Object.keys(condition).length) throw new Error('it has no operator')
  for (const [operator, value] of Object.entries(condition)) {
    if (!validOperatorSet.has(operator as never)) throw new Error(`there is no operator "${operator}"`)
    if (LISTS.includes(operator) && !Array.isArray(value) && !['string', 'number'].includes(typeof value)) throw new Error(`"${operator}" needs a list`)
  }
}

/** Where a path first leads into another collection, if it does. */
function follow(asked: Asked, collection: CollectionSlug, path: string, history: boolean): { link: string; to: CollectionSlug; rest: string } | undefined {
  const { payload } = asked
  const { config } = payload.collections[collection]!
  const fields = history ? buildVersionCollectionFields(payload.config, config, true) : config.flattenedFields
  const parts = path.split('.')
  // Payload's own reading of it, which knows languages, groups and blocks.
  const read = (count: number) => getLocalizedPaths({ collectionSlug: collection, fields, incomingPath: parts.slice(0, count).join('.'), locale: localeOf(asked), overrideAccess: true, parentIsLocalized: false, payload, showHiddenFields: true })
  if (read(parts.length).some(({ invalid }) => invalid)) throw new Error('there is no such field')
  const end = parts.findIndex((_, index) => read(index + 1).length > 1)
  if (end < 0) return
  const { field } = read(end)[0]!
  if ((field.type !== 'relationship' && field.type !== 'upload') || typeof field.relationTo !== 'string') throw new Error('it leads through a field that isn’t a relationship to one collection')
  return { link: parts.slice(0, end).join('.'), to: field.relationTo as CollectionSlug, rest: parts.slice(end).join('.') }
}

/** Throws when the adapter would leave a condition out, or make another one of it. */
async function keeps(asked: Asked, collection: CollectionSlug, where: Where, history: boolean) {
  const { payload } = asked
  const models = payload.db as unknown as Record<'collections' | 'versions', Record<string, { buildQuery: Build; find: () => { cast: (model: unknown, query: object) => void } }>>
  const model = models[history ? 'versions' : 'collections'][collection]!
  const query = await model.buildQuery({ payload, locale: localeOf(asked), where })
  const [[operator, value]] = Object.values(where).flatMap((condition) => Object.entries(condition)) as [[string, unknown]]
  if (!Object.keys(query).length) throw new Error(`"${operator}" would be left out`)
  // An id that can't be one is looked for as if none was given, which finds what has none.
  const [found] = Object.values(query)
  if (value !== undefined && isRecord(found) && '$eq' in found && found.$eq === undefined) throw new Error('its value can’t be an id')
  // Mongoose does this as well before it asks, and fails with everything else the rule says.
  model.find().cast(model, query)
}
