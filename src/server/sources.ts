import type { CollectionSlug, Payload, PayloadRequest, Where } from 'payload'
import { LIMITS, poolOf, resolveText, sourcedQuestions, type Choice, type FormDefinition, type LocalizedText } from '../core/index.js'
import { checkText } from '../core/questionTypes.js'
import { calculatedIn, fillOffers, type Offered } from '../core/offers.js'
import { isId, isRecord } from '../core/util.js'
import { exactly } from './exactly.js'
import { PlainError, safeMessage } from './log.js'
import type { FormInfo, FormsContext } from './options.js'
import { ask } from './payloads.js'

/*
 * Choices that come from a collection of the site, such as courses. A form
 * keeps only the name of the source. What is on offer is looked up when someone
 * opens the form and again when they send it.
 *
 * Two questions are asked here, and they are not the same. What someone may
 * newly pick depends on the site's `where` and on what visitors may read. How
 * many places a document has doesn't: the team can still give a place in a
 * course that takes no new people.
 */

type Id = number | string
/** A document of the source, with every language of its localized fields: `{ title: { en: 'Pottery', de: 'Töpfern' } }`. */
// The site knows what its documents look like. This is what lets it write `course.title`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SourceDoc = any
export interface SourceChoice {
  /** For more than one choice per document, such as the evenings of a course: something that never changes, like the id of a row. */
  id?: Id
  label: LocalizedText
  /** Places of this choice alone, next to those of the document. Needs an `id`. `null`, or leaving it out, for no limit. */
  places?: number | null
  /** What it costs, for forms that calculate with it. Default: what `price` of the source says. */
  price?: number | null
}
export interface ChoiceSource {
  /** Stored in forms, so don't change it later. */
  name: string
  /** What editors see. Default: the name. */
  label?: string
  collection: string
  /** Which documents are on offer right now, such as those that still take sign-ups. Asked each time, so a date works by itself. */
  where?: (args: { form: FormInfo }) => Where
  sort?: string
  /** On sites with several tenants: the field that says whose a document is. Forms need a field of the same name. */
  tenant?: string
  /** Forms and documents of one inventory share a register for their places. Only for businesses that never share a form. Default: `main`. */
  inventory?: string
  /** How many places the whole document has. `null` for no limit. Leaving it out is an error, so a forgotten field can't mean that. */
  places: (doc: SourceDoc) => number | null
  /**
   * What the document costs, for forms that calculate with it. In the currency of those forms. Someone picks only what
   * has a price there, so a forgotten one never means that it is free. Say `0` for that.
   * A negative one, or anything else that isn't a price, counts as none.
   */
  price?: (doc: SourceDoc) => number | null | undefined
  /** What people pick. Default: one choice with the document's title. */
  choices?: (doc: SourceDoc) => SourceChoice | readonly SourceChoice[]
}

/** The places of a whole document start like this, those of one of its choices go on with `/` and its id. Those of a form look different, see `places.ts`. */
export const DOC_POOL = 'doc/'
const docPool = (collection: string, key: string) => `${DOC_POOL}${collection}/${key}`

/** Numbers can be given out again after a document is deleted, which SQLite does by default. With the time it was made, they can't be mistaken. */
const keyOf = ({ id, createdAt }: { id: Id; createdAt?: string }): string => (typeof id === 'number' && createdAt ? `${id}-${Date.parse(createdAt).toString(36)}` : String(id))
/** Whether this document is the one that a choice stood for, and not a newer one with its number. */
export const isPicked = (doc: { id: Id; createdAt?: string }, pick: string): boolean => { const key = keyOf(doc); return pick === key || pick.startsWith(`${key}_`) }
/**
 * What a link to a form says for this document, such as `/register?course=…`. For one of several choices, add the id
 * that the source gives it.
 */
export function choiceId(doc: { id: Id; createdAt?: string }, choice?: Id): string {
  // Such a link would only ever say that this is no longer available.
  if (typeof doc.id === 'number' && !doc.createdAt) throw new Error('[payload-forms] `choiceId` needs the document’s `createdAt` too. If you read it with `select`, add `createdAt: true`.')
  return idOf(keyOf(doc), choice)
}
const idOf = (key: string, choice?: Id): string => (choice === undefined ? key : `${key}_${choice}`)
function idIn(payload: Payload, collection: string, key: string): Id {
  const type = payload.collections[collection as CollectionSlug]?.customIDType ?? payload.db.defaultIDType
  return type === 'number' ? Number.parseInt(key, 10) : key
}

interface Described { /** How many places each pool has, `null` for no limit. */ pools: Map<string, number | null>; choices: (Offered & { /** Why its price can't be used. */ wrong?: string; pools: string[]; /** As the source gave it, for one of several. */ own?: Id })[] }
function limit(value: unknown, what: string): number | null {
  if (value === null || (Number.isInteger(value) && (value as number) >= 0)) return value as number | null
  throw new Error(`${what} has to say how many places there are: a whole number, or null for no limit.`)
}
/** A price that can't be right counts as none: nobody may sign up for less because of a typo, and forms that don't calculate have nothing to do with it. */
function priceIn(read: () => unknown): { price?: number; wrong?: string } {
  try {
    const value = read()
    if (value === null || value === undefined) return {}
    return typeof value === 'number' && value >= 0 && value <= 1e9 ? { price: value } : { wrong: 'it has to be a number of 0 or more' }
  } catch (error) { return { wrong: safeMessage(error) } }
}
/** What a document offers, as the site's functions of one source say. */
function describe(source: ChoiceSource, payload: Payload, doc: SourceDoc): Described {
  const key = keyOf(doc)
  const whole = docPool(source.collection, key)
  const pools = new Map([[whole, limit(source.places(doc), `The source “${source.name}”`)]])
  const title = payload.collections[source.collection as CollectionSlug]?.config.admin.useAsTitle ?? 'id'
  const found = source.choices ? source.choices(doc) : { label: isRecord(doc[title]) ? doc[title] as LocalizedText : String(doc[title] ?? '') }
  const seen = new Set<string>()
  const choices = (Array.isArray(found) ? found as readonly SourceChoice[] : [found as SourceChoice]).map((choice) => {
    const id = idOf(key, choice.id)
    if (!isId(id)) throw new Error(`The source “${source.name}” has a choice whose id has other characters than letters, numbers, - and _, or too many.`)
    // Rules ignore upper and lower case, so ids can't differ only by that.
    if (seen.has(id.toLowerCase())) throw new Error(`The source “${source.name}” gives the choice “${id}” twice. With several choices, each needs an id of its own.`)
    seen.add(id.toLowerCase())
    // Without an id, it stands for the whole document, whose places the source says itself.
    if (choice.id === undefined && 'places' in choice) throw new Error(`A choice of the source “${source.name}” needs an id to have places of its own.`)
    // Counted from the start, because it can get a limit later.
    const own = choice.id === undefined ? undefined : `${whole}/${choice.id}`
    if (own) pools.set(own, 'places' in choice ? limit(choice.places, `A choice of the source “${source.name}”`) : null)
    // Languages without a text are null here.
    const label = isRecord(choice.label) ? Object.fromEntries(Object.entries(choice.label).filter(([, text]) => typeof text === 'string' && text.trim())) as Record<string, string> : choice.label
    const problem = (isRecord(label) ? Object.keys(label).length : String(label ?? '').trim()) ? checkText(label, LIMITS.label) : 'has no text'
    if (problem) throw new Error(`The choice “${id}” of the source “${source.name}” ${problem}.`)
    return { id, label, ...priceIn(() => choice.price ?? source.price?.(doc)), pools: [whole, ...(own ? [own] : [])], ...(choice.id !== undefined && { own: choice.id }) }
  })
  return { pools, choices }
}

/**
 * How many places a document has. Two sources can offer the same one. Then the stricter counts for both, and when one
 * of them can't say, nobody knows: what the other says could be too many.
 */
function placesOf(context: FormsContext, payload: Payload, collection: string, doc: SourceDoc): Map<string, number | null> {
  const found = new Map<string, number | null>()
  for (const source of sourcesOf(context, collection)) for (const [pool, max] of describe(source, payload, doc).pools) {
    const before = found.get(pool)
    found.set(pool, before === undefined || before === null ? max : max === null ? before : Math.min(before, max))
  }
  return found
}

const sourcesOf = ({ options }: FormsContext, collection: string) => (options.choiceSources ?? []).filter((source) => source.collection === collection)
/** Everything about the document counts here, and only what comes out of `describe` goes anywhere. */
const everything = { depth: 0, draft: false, locale: 'all', overrideAccess: true } as const

/**
 * How many places these pools have now, whether or not the documents still take new people. Pools of documents that are
 * gone, or can't be understood, are missing here: that must never be read as no limit.
 */
export async function limitsNow(context: FormsContext, payload: Payload, pools: Iterable<string>, req?: PayloadRequest): Promise<Map<string, number | null>> {
  const wanted = new Set([...pools].filter((pool) => pool.startsWith(DOC_POOL)))
  const documents = new Map<string, Set<string>>()
  for (const pool of wanted) {
    const [, collection, key] = pool.split('/') as [string, string, string]
    documents.set(collection, (documents.get(collection) ?? new Set()).add(key))
  }
  const found = new Map<string, number | null>()
  // One after the other: MongoDB doesn't support more at once in a transaction.
  for (const [collection, keys] of documents) {
    if (!sourcesOf(context, collection).length) continue
    const all = [...keys]
    // Databases take only so many values at once.
    for (let at = 0; at < all.length; at += 500) {
      const where = { id: { in: all.slice(at, at + 500).map((key) => idIn(payload, collection, key)) } }
      const { docs } = await payload.find({ collection: collection as CollectionSlug, where, pagination: false, ...everything, req } as never) as unknown as { docs: SourceDoc[] }
      for (const doc of docs) {
        if (!keys.has(keyOf(doc))) continue
        try {
          for (const [pool, max] of placesOf(context, payload, collection, doc)) if (wanted.has(pool)) found.set(pool, max)
        } catch (error) {
          payload.logger.error({ msg: `[payload-forms] can’t tell how many places a document of “${collection}” has: ${safeMessage(error)}` })
        }
      }
    }
  }
  return found
}

/** Whether someone may edit all of these documents, so also give more places in them than there are. */
export async function mayChange({ options }: FormsContext, req: PayloadRequest, documents: readonly string[]): Promise<boolean> {
  const { payload } = req
  for (const document of documents) {
    const [, name, key] = document.split('/') as [string, string, string]
    const collection = name as CollectionSlug
    const rule = payload.collections[collection]?.config.access.update
    if (!rule || !options.choiceSources?.some((source) => source.collection === name)) return false
    const id = idIn(payload, name, key)
    const doc = await payload.findByID({ collection, id, disableErrors: true, ...everything, req } as never) as SourceDoc
    // Another one can have its number since.
    const there = Boolean(doc) && keyOf(doc) === key
    const allowed = await ask(rule, collection, { req, ...(there && { id }) })
    if (!allowed) return false
    // When it is gone, nobody can say whether it meets a condition.
    if (typeof allowed === 'object' && (!there || !(await payload.count({ collection, where: { and: [{ id: { equals: id } }, await exactly(req, collection, allowed)] }, req, overrideAccess: true })).totalDocs)) return false
  }
  return true
}

/** What a choice stands for. Visitors never get this. */
export interface Offer { /** The places it takes. */ pools: string[]; document: { relationTo: string; value: Id }; /** Which one of the document's, if it has several. */ choice?: Id }
/** What a form offers right now. */
export interface Offers {
  /** By `question:choice`. */
  picks: Map<string, Offer>
  limits: Map<string, number | null>
}
const offersOf = new WeakMap<FormDefinition, Offers>()
/** What was on offer when this definition was filled in. */
export const offersIn = (definition: FormDefinition): Offers | undefined => offersOf.get(definition)

const tenantOf = (value: unknown): string => { const id = isRecord(value) ? value.id : value; return id === undefined || id === null ? '' : String(id) }

/**
 * The register that a form with these questions books in, or undefined when it keeps its own. Throws when its sources
 * don't belong together: all places that one response takes have to be in one register.
 */
export function sharedHome({ options }: FormsContext, definition: FormDefinition, form: Readonly<Record<string, unknown>>): string | undefined {
  const homes = new Set(sourcedQuestions(definition).map(({ settings }) => {
    const source = options.choiceSources?.find(({ name }) => name === settings.choicesFrom)
    if (!source) throw new PlainError(`This site no longer has the source “${settings.choicesFrom}” for choices.`)
    const tenant = source.tenant ? tenantOf(form[source.tenant]) : ''
    if (source.tenant && !tenant) throw new PlainError('Choose whose form this is first. Its choices depend on that.')
    return `shared/${source.inventory ?? 'main'}/${encodeURIComponent(tenant)}`
  }))
  if (homes.size > 1) throw new PlainError('These questions take their choices from collections that this site keeps apart. Use a form for each of them.')
  return [...homes][0]
}

/** The documents of a source that visitors may pick now. */
async function documentsOf(context: FormsContext, payload: Payload, source: ChoiceSource, form: FormInfo): Promise<SourceDoc[]> {
  const collection = source.collection as CollectionSlug
  const config = payload.collections[collection]?.config
  if (!config) throw new Error(`There is no collection “${source.collection}” for the source “${source.name}”.`)
  // They tell whether a document changed between two looks at it, and one from another that had the same number before.
  if (config.timestamps === false) throw new Error(`The collection “${source.collection}” needs \`timestamps\` to be a source of choices.`)
  const and: Where[] = [
    ...(source.where ? [source.where({ form })] : []),
    ...(source.tenant ? [{ [source.tenant]: { equals: isRecord(form.doc[source.tenant]) ? (form.doc[source.tenant] as { id: Id }).id : form.doc[source.tenant] } }] : []),
    ...(config.versions?.drafts ? [{ _status: { equals: 'published' } }] : []),
  ]
  const where = await exactly({ payload }, collection, { and })
  // As someone who isn't signed in: what is offered here, everyone can see. One more than fits, to notice.
  const { docs: open } = await payload.find({ collection, where, depth: 0, draft: false, limit: LIMITS.choices + 1, pagination: false, ...(source.sort && { sort: source.sort }), overrideAccess: false } as never) as unknown as { docs: { id: Id; updatedAt?: string }[] }
  if (open.length > LIMITS.choices) throw new Error(`The source “${source.name}” offers more than ${LIMITS.choices} documents at once.`)
  if (!open.length) return []
  // With the fields that visitors may not read, or a hidden number of places would look like none.
  const { docs } = await payload.find({ collection, where: { and: [where, { id: { in: open.map(({ id }) => id) } }] }, pagination: false, ...everything } as never) as unknown as { docs: SourceDoc[] }
  const all = new Map(docs.map((doc) => [doc.id, doc]))
  return open.flatMap(({ id, updatedAt }) => {
    const doc = all.get(id)
    // Someone changed it between the two. It may not be for visitors anymore.
    return doc && updatedAt && doc.updatedAt === updatedAt ? [doc] : []
  })
}

type Elsewhere = (documents: string[]) => Promise<ReadonlySet<string>>
interface Found { choices: Offered[]; offers: Map<string, Offer>; limits: Map<string, number | null> }
/**
 * What a source offers this form now, with prices. `elsewhere` says which of these documents have their places in
 * another register, because they belonged to someone else before. They aren't offered.
 */
export async function lookUp(context: FormsContext, payload: Payload, form: FormInfo, name: string, elsewhere: Elsewhere): Promise<Found> {
  const source = context.options.choiceSources?.find((one) => one.name === name)
  if (!source) throw new PlainError(`This site no longer has the source “${name}” for choices.`)
  const described = (await documentsOf(context, payload, source, form)).flatMap((doc) => {
    try { return [{ ...describe(source, payload, doc), document: { relationTo: source.collection, value: doc.id as Id }, pools: placesOf(context, payload, source.collection, doc) }] } catch (error) {
      payload.logger.error({ msg: `[payload-forms] a document of the source “${name}” isn’t offered: ${safeMessage(error)}` })
      return []
    }
  })
  const documents = described.map(({ pools }) => [...pools.keys()][0]!)
  const others = documents.length ? await elsewhere(documents) : new Set<string>()
  // Whoever moved one of them will look for the reason.
  if (others.size) payload.logger.error({ msg: `[payload-forms] form ${form.id} doesn’t offer ${[...others].map((document) => document.slice(DOC_POOL.length)).join(', ')}, because people signed up for it when it belonged to another tenant or inventory. Make a new document instead.` })
  const found: Found = { choices: [], offers: new Map(), limits: new Map() }
  // With ids that people write themselves, “pottery” with the choice “advanced” is called like another document “pottery_advanced”.
  const counts = new Map<string, number>()
  for (const { choices } of described) for (const { id } of choices) counts.set(id.toLowerCase(), (counts.get(id.toLowerCase()) ?? 0) + 1)
  const twice = [...counts].filter(([, count]) => count > 1).map(([id]) => id)
  if (twice.length) payload.logger.error({ msg: `[payload-forms] the source “${name}” doesn’t offer ${twice.map((id) => `“${id}”`).join(', ')}, because several of its documents have a choice with this id.` })
  for (const { choices, document, pools } of described.filter((_, index) => !others.has(documents[index]!))) {
    for (const [pool, max] of pools) found.limits.set(pool, max)
    for (const { id, label, price, wrong, pools: taken, own } of choices) {
      if (twice.includes(id.toLowerCase())) continue
      if (wrong !== undefined) payload.logger.error({ msg: `[payload-forms] can’t use the price of “${id}” in the source “${name}”: ${wrong}. Forms that calculate with it don’t offer it.` })
      found.choices.push({ id, label, ...(price !== undefined && { price }) })
      found.offers.set(id, { pools: taken, document, ...(own !== undefined && { choice: own }) })
    }
  }
  return found
}

/** The definition with its choices and prices filled in, as visitors get it. */
export async function fillIn(context: FormsContext, payload: Payload, form: FormInfo, definition: FormDefinition, elsewhere: Elsewhere): Promise<FormDefinition> {
  const questions = sourcedQuestions(definition)
  if (!questions.length) return definition
  const calculated = calculatedIn(definition)
  const found = new Map<string, Found>()
  for (const name of new Set(questions.map(({ settings }) => settings.choicesFrom))) {
    const one = await lookUp(context, payload, form, name, elsewhere)
    found.set(name, one)
    const free = one.choices.filter(({ price }) => price === undefined).map(({ id }) => id)
    if (free.length && questions.some(({ id, settings }) => settings.choicesFrom === name && calculated.has(id))) payload.logger.error({ msg: `[payload-forms] form ${form.id} doesn’t offer ${free.join(', ')} of the source “${name}”, because it calculates with the price, and there is none.` })
  }
  const filled = fillOffers(definition, (name) => found.get(name)?.choices)
  offersOf.set(filled, {
    picks: new Map(sourcedQuestions(filled).flatMap(({ id, settings }) => (settings as unknown as { choices: Choice[] }).choices.map((choice) => [poolOf(id, choice.id), found.get(settings.choicesFrom)!.offers.get(choice.id)!] as const))),
    limits: new Map([...found.values()].flatMap(({ limits }) => [...limits])),
  })
  return filled
}

/** Why this form can't be published: it calculates with something that has no price. What can't be looked up now is said to visitors instead. */
export async function missingPrice(context: FormsContext, payload: Payload, form: FormInfo, definition: FormDefinition): Promise<string | undefined> {
  const calculated = calculatedIn(definition)
  for (const name of new Set(sourcedQuestions(definition).filter(({ id }) => calculated.has(id)).map(({ settings }) => settings.choicesFrom))) {
    const source = context.options.choiceSources?.find((one) => one.name === name)
    const docs = source ? await documentsOf(context, payload, source, form).catch(() => []) : []
    for (const doc of docs) {
      let free: Offered | undefined
      try { free = describe(source!, payload, doc).choices.find(({ price }) => price === undefined) } catch { /* It isn't offered. The log says why when someone opens the form. */ }
      if (free) return `“${resolveText(free.label)}” has no price that can be used, and this form calculates with it. Correct its price in the collection, or take the question out of the calculation.`
    }
  }
  return undefined
}
