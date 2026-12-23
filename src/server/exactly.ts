import { buildVersionCollectionFields, getLocalizedPaths, type CollectionSlug, type Payload, type PayloadRequest, type Where } from 'payload'
import { isRecord } from '../core/util.js'
import { safeMessage } from './log.js'
import { isMongo } from './mongo.js'
import { assertOperators, assertValue, isLocalized, nestedIn, plain } from './readable.js'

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
 *
 * What has a value for each language counts in the site's default language.
 * Whoever sends a request chooses its language, and could pick an empty one.
 */

export const NOTHING: Where = { id: { in: [] } }
/** A request, or only Payload where there is none. */
type Asked = PayloadRequest | { payload: Payload }
type Build = (args: { payload: Payload; locale?: string; where: Where }) => Promise<Record<string, unknown>>

interface How { /** The condition is on Payload's history of the collection. */ history?: boolean; /** Throws when it can't read something. */ strict?: boolean }

/** The same condition on a collection, in a way that the database gets all of it. */
export async function exactly(asked: Asked, collection: CollectionSlug, where: Where, how: How = {}): Promise<Where> {
  const parts: Where[] = []
  // One after the other: MongoDB doesn't support more at once in a transaction.
  for (const [key, condition] of Object.entries(where)) {
    if (!/^(and|or)$/i.test(key) || !Array.isArray(condition)) parts.push(await one(asked, collection, key, condition, how))
    // Payload reads this as no condition. A rule such as `{ or: teams.map(…) }` means nothing for someone without teams.
    else if (/^or$/i.test(key) && !condition.length) {
      if (how.strict) throw new Error('"or" has no conditions')
      parts.push(NOTHING)
    } else {
      const inside: Where[] = []
      for (const part of condition) inside.push(isRecord(part) ? await exactly(asked, collection, part as Where, how) : unread(asked, collection, key, new Error('a part of it is missing'), how))
      parts.push({ [key.toLowerCase()]: inside })
    }
  }
  return parts.length === 1 ? parts[0]! : parts.length ? { and: parts } : {}
}

function unread({ payload }: Asked, collection: CollectionSlug, key: string, error: unknown, { strict }: How): Where {
  if (strict) throw error
  payload.logger.error({ msg: `[payload-forms] a condition on "${key}" of "${collection}" counts as not met, because the database can’t be asked about it: ${safeMessage(error)}` })
  return NOTHING
}

async function one(asked: Asked, collection: CollectionSlug, key: string, condition: unknown, how: How): Promise<Where> {
  const { payload } = asked
  const { config } = payload.collections[collection]!
  const { localization } = payload.config
  const locale = localization ? localization.defaultLocale : undefined
  try {
    assertOperators(condition)
    const incomingPath = key.replaceAll('__', '.')
    const fields = how.history ? buildVersionCollectionFields(payload.config, config, true) : config.flattenedFields
    // Payload's own reading of a path, which knows languages, groups and blocks. One for each collection it leads through.
    const paths = getLocalizedPaths({ collectionSlug: collection, fields, incomingPath, locale, overrideAccess: true, parentIsLocalized: false, payload, showHiddenFields: true })
    if (paths.some(({ invalid }) => invalid)) throw new Error('there is no such field')
    const { field, collectionSlug, path: last } = paths.at(-1)!
    // Of a relationship to several collections, Payload doesn't say in which language it looks.
    if (localization && 'relationTo' in field && Array.isArray(field.relationTo) && ((paths.length > 1 && !isMongo(payload)) || isLocalized(payload, incomingPath, fields))) throw new Error('it can have a value for each language')
    const path = paths.map((step) => step.path).join('.')
    // In the history, that is the id of a version.
    const of = last === 'id' && !(how.history && paths.length === 1) ? collectionSlug as CollectionSlug : undefined
    // One operator each: the SQL databases stop after some, such as `not_equals`, and leave out those that come after it.
    const single: Where[] = []
    for (const [operator, given] of Object.entries(condition)) {
      const value = plain(field, operator, given, of)
      const inside = nestedIn(field, operator, value)
      if (inside && !Object.keys(value as object).length) throw new Error(`"${operator}" has no condition`)
      if (!inside) assertValue(payload, field, last, operator, value, of)
      single.push({ [path]: { [operator]: inside ? await exactly(asked, inside, value as Where, { strict: true }) : value } } as Where)
    }
    const each = single.length > 1 ? { and: single } : single[0]!
    if (!isMongo(payload)) return each
    if (paths.length === 1) {
      for (const where of single) await keeps(payload, collection, where, how.history)
      return each
    }
    const [{ field: link, path: from }, ...rest] = paths as [typeof paths[number], ...typeof paths]
    if ((link.type !== 'relationship' && link.type !== 'upload') || typeof link.relationTo !== 'string') throw new Error('it leads through a field that isn’t a relationship to one collection')
    const to = link.relationTo as CollectionSlug
    // Everything at once, so that one document has to meet all of it.
    const { docs } = await payload.db.find<{ id: number | string }>({ collection: to, where: await exactly(asked, to, { [rest.map((step) => step.path).join('.')]: condition } as Where, { strict: true }), select: {}, limit: 0, pagination: false, ...('context' in asked && { req: asked }) })
    return { [from]: { in: docs.map(({ id }) => id) } }
  } catch (error) {
    return unread(asked, collection, key, error, how)
  }
}

/** Throws when the adapter would leave a condition out, or can't ask about it. */
async function keeps(payload: Payload, collection: CollectionSlug, where: Where, history = false) {
  const models = payload.db as unknown as Record<'collections' | 'versions', Record<string, { buildQuery: Build; find: () => { cast: (model: unknown, query: object) => void } }>>
  const model = models[history ? 'versions' : 'collections'][collection]!
  const query = await model.buildQuery({ payload, where })
  if (!Object.keys(query).length) throw new Error('it would be left out')
  // Mongoose does this as well before it asks, and fails with everything else the rule says.
  model.find().cast(model, query)
}
