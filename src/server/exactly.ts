import { buildVersionCollectionFields, getLocalizedPaths, type CollectionSlug, type Payload, type PayloadRequest, type Where } from 'payload'
import { isRecord } from '../core/util.js'
import { safeMessage } from './log.js'
import { isMongo } from './mongo.js'
import { assertOperators, assertValue, nestedIn } from './readable.js'

/*
 * Payload leaves out conditions it can't read, such as an operator it doesn't
 * know or `{ tenant: { in: undefined } }`. What is left of a rule is then met by
 * more than it should be, or by everything. What it would leave out is met by
 * nothing here. That never lets anyone see more: the only "not" around other
 * conditions is a condition as a value, and then the whole of it counts as unread.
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

interface How { /** The condition is on Payload's history of the collection. */ history?: boolean; /** Throws when it can't read something. */ strict?: boolean }

/** The same condition on a collection, in a way that the database gets all of it. */
export async function exactly(asked: Asked, collection: CollectionSlug, where: Where, how: How = {}): Promise<Where> {
  const parts: Where[] = []
  // One after the other: MongoDB doesn't support more at once in a transaction.
  for (const [key, condition] of Object.entries(where)) {
    if (/^or$/i.test(key) && Array.isArray(condition) && !condition.length) {
      // Payload reads this as no condition. A rule such as `{ or: teams.map(…) }` means nothing for someone without teams.
      if (how.strict) throw new Error('"or" has no conditions')
      parts.push(NOTHING)
    } else if (/^(and|or)$/i.test(key) && Array.isArray(condition)) {
      const inside: Where[] = []
      for (const part of condition) inside.push(await exactly(asked, collection, part, how))
      parts.push({ [key.toLowerCase()]: inside })
    } else parts.push(await one(asked, collection, key, condition, how))
  }
  return parts.length === 1 ? parts[0]! : parts.length ? { and: parts } : {}
}

async function one(asked: Asked, collection: CollectionSlug, key: string, condition: unknown, { history = false, strict = false }: How): Promise<Where> {
  const { payload } = asked
  try {
    assertOperators(condition)
    const path = key.replaceAll('__', '.')
    const paths = pathsIn(asked, collection, path, history)
    const { field, collectionSlug, path: rest } = paths.at(-1)!
    // In the history, that is the id of a version.
    const of = rest === 'id' && !(history && paths.length === 1) ? collectionSlug as CollectionSlug : undefined
    // One operator each: the SQL databases stop after some, such as `not_equals`, and leave out those that come after it.
    const single: Where[] = []
    for (const [operator, value] of Object.entries(condition)) {
      const inside = nestedIn(field, operator, value)
      if (inside && !Object.keys(value as object).length) throw new Error(`"${operator}" has no condition`)
      if (!inside) assertValue(payload, field, operator, value, of)
      single.push({ [key]: { [operator]: inside ? await exactly(asked, inside, value as Where, { strict: true }) : value } } as Where)
    }
    const each = single.length > 1 ? { and: single } : single[0]!
    if (!isMongo(payload)) return each
    const through = follow(asked, collection, path, history)
    if (!through) {
      for (const where of single) await keeps(asked, collection, where, history)
      return each
    }
    // Everything at once, so that one document has to meet all of it.
    const { docs } = await payload.db.find<{ id: number | string }>({ collection: through.to, where: await exactly(asked, through.to, { [through.rest]: condition } as Where, { strict: true }), limit: 0, pagination: false, ...('context' in asked && { req: asked }) })
    return { [through.link]: { in: docs.map(({ id }) => id) } }
  } catch (error) {
    if (strict) throw error
    payload.logger.error({ msg: `[payload-forms] a condition on "${key}" of "${collection}" counts as not met, because the database can’t be asked about it: ${safeMessage(error)}` })
    return NOTHING
  }
}

/** Payload's own reading of a path, which knows languages, groups and blocks. One for each collection it leads through. */
function pathsIn(asked: Asked, collection: CollectionSlug, path: string, history: boolean) {
  const { payload } = asked
  const { config } = payload.collections[collection]!
  const fields = history ? buildVersionCollectionFields(payload.config, config, true) : config.flattenedFields
  return getLocalizedPaths({ collectionSlug: collection, fields, incomingPath: path, locale: localeOf(asked), overrideAccess: true, parentIsLocalized: false, payload, showHiddenFields: true })
}

/** Where a path first leads into another collection, if it does. */
function follow(asked: Asked, collection: CollectionSlug, path: string, history: boolean): { link: string; to: CollectionSlug; rest: string } | undefined {
  const parts = path.split('.')
  const read = (count: number) => pathsIn(asked, collection, parts.slice(0, count).join('.'), history)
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
  // An id that can't be one is looked for as if none was given, which finds what has none. Only `null` asks for that.
  const [found] = Object.values(query)
  if (value !== null && value !== 'null' && isRecord(found) && '$eq' in found && found.$eq === undefined) throw new Error('its value can’t be an id')
  // Mongoose does this as well before it asks, and fails with everything else the rule says.
  model.find().cast(model, query)
}
