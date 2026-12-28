import type { CollectionSlug, Payload, PayloadRequest, Where } from 'payload'
import { elsewhere, homeOf, type PlacesNow } from './places.js'
import { fillIn, lookUp, sharedHome } from './sources.js'
import type { Offered } from '../core/offers.js'
import { checksOf, misfits, missingTypes, outdated, sourcedQuestions, type FormDefinition } from '../core/index.js'
import { isCounted } from './counts.js'
import { maxFileBytes } from './files.js'
import { formMatches } from './access.js'
import { safeMessage } from './log.js'
import { isMongo } from './mongo.js'
import type { FormInfo, FormsContext, LiveForm } from './options.js'
import { readToken, readyFor, sayNotReady } from './payments.js'

export interface VersionDoc {
  id: number | string
  number: number
  definition: FormDefinition
  /** What was published together with it. Visitors must never get these. */
  followUps?: unknown
  keepDays?: number | null
  extensions?: unknown
  automatic?: unknown
  createdAt: string
}

export async function latestVersion({ slugs }: FormsContext, payload: Payload, form: number | string, req?: PayloadRequest): Promise<VersionDoc | undefined> {
  const { docs } = await payload.find({
    collection: slugs.versions, where: { form: { equals: form } }, sort: '-number', limit: 1, depth: 0, pagination: false,
    // Callers decide who may see the result; visitors cannot read this collection.
    overrideAccess: true, req,
  })
  return docs[0] as unknown as VersionDoc | undefined
}

export type FormLookup =
  | { form: FormInfo; latest: VersionDoc; closed: boolean; /** It is only closed because it can't take payments, or its choices can't be looked up, right now. That passes. */ paused?: boolean; /** For forms that ask for money. */ payment?: { test: boolean } }
  | undefined

/**
 * The published form and its live version, or undefined when there is none.
 * Reads with full access, because visitors cannot read forms: return only
 * `latest.definition` and `latest.number` to them. With `unpublished`, also one
 * that was published before, as a closed one: only for `findFor`.
 */
export async function findLive(context: FormsContext, payload: Payload, rawId: unknown, req?: PayloadRequest, where?: Where, unpublished = false): Promise<FormLookup> {
  const id = toId(context, payload, rawId)
  if (id === undefined) return
  const form = (await payload.findByID({
    collection: context.slugs.forms, id, depth: 0, draft: false, disableErrors: true, overrideAccess: true, req,
  })) as unknown as { id: number | string; title: string; _status?: string; acceptingResponses?: boolean; closesAt?: string } | null
  if (!form || (form._status !== 'published' && !unpublished)) return
  if (where && !(await formMatches(context, req ?? { payload }, form.id, where))) return
  const stored = await latestVersion(context, payload, form.id, req)
  if (!stored) return
  // What is on offer can't be told right now. That isn't the same as nothing.
  const filled = await withChoices(context, payload, { id: form.id, title: form.title, doc: form }, stored).catch((error: unknown) => { payload.logger.error({ msg: `[payload-forms] form ${form.id} is closed, because its choices can’t be looked up: ${safeMessage(error)}` }) })
  const latest = filled ?? stored
  // Nobody can answer such a question or check its answer. Better closed than broken.
  const missing = missingTypes(latest.definition, context.types)
  const old = outdated(context.options.extensions ?? [], latest.definition, latest.extensions)
  if (old.length) payload.logger.error({ msg: `[payload-forms] form ${form.id} is closed, because what these extensions keep on it is from another version: ${old.join(', ')}` })
  if (missing.length) payload.logger.error({ msg: `[payload-forms] form ${form.id} is closed, because it uses question types this site doesn’t have: ${missing.join(', ')}` })
  // A type can have become stricter, or the site can have put its own in its place.
  const wrong = misfits(latest.definition, context.types, context.custom)
  if (wrong.length) payload.logger.error({ msg: `[payload-forms] form ${form.id} is closed, because the settings of these questions are no longer valid: ${wrong.join(', ')}. Correct them in the builder and publish it again.` })
  const info: FormInfo = { id: form.id, title: form.title, doc: form }
  const account = latest.definition.payment && await readyFor(context, payload, info)
  // Better closed than full of people who think they have signed up.
  const broke = typeof account === 'string' && account
  if (broke) payload.logger.error({ msg: `[payload-forms] form ${form.id} is closed, because it asks for a payment: ${sayNotReady(broke)}` })
  const shut = form._status !== 'published' || missing.length > 0 || old.length > 0 || wrong.length > 0 || Boolean(context.options.disabled) || form.acceptingResponses === false
    || Boolean(form.closesAt && Date.parse(form.closesAt) <= Date.now())
  return { form: info, latest, closed: shut || !filled || Boolean(broke), ...((broke || !filled) && !shut && { paused: true }), ...(typeof account === 'object' && { payment: { test: account.connection.test } }) }
}

/** A definition from the builder with the choices this form would offer now, before it is published. */
export async function offeredTo(context: FormsContext, payload: Payload, form: FormInfo, definition: FormDefinition): Promise<FormDefinition> {
  const home = sharedHome(context, definition, form.doc)
  return home === undefined ? definition : fillIn(context, payload, form, definition, (documents) => elsewhere(context, payload, home, documents))
}

/** What one source offers this form now, with prices. */
export async function offeredBy(context: FormsContext, payload: Payload, form: FormInfo, source: string): Promise<Offered[]> {
  const home = sharedHome(context, { pages: [{ id: 'p', questions: [{ id: 'q', type: 'radio', label: source, settings: { choicesFrom: source } }] }] }, form.doc)!
  return (await lookUp(context, payload, form, source, (documents) => elsewhere(context, payload, home, documents))).choices
}

/** The same version with the choices that come from a collection, as they are now. */
export async function withChoices(context: FormsContext, payload: Payload, form: FormInfo, version: VersionDoc): Promise<VersionDoc> {
  if (!sourcedQuestions(version.definition).length) return version
  const home = sharedHome(context, version.definition, form.doc)!
  // Someone gave the form to another tenant without publishing it, or the site changed how it keeps them apart.
  if (await homeOf(context, payload, form.id) !== home) throw new Error('its places are in another register')
  return { ...version, definition: await fillIn(context, payload, form, version.definition, (documents) => elsewhere(context, payload, home, documents)) }
}

/**
 * The form for one visitor. With the token of a response to it, they come back
 * from paying, and also find it when it has closed or is no longer published:
 * they want to know what happened to their money. `returned` says so.
 */
export async function findFor(context: FormsContext, payload: Payload, rawId: unknown, token: unknown, req?: PayloadRequest, where?: Where): Promise<{ live: FormLookup; returned: boolean }> {
  const id = toId(context, payload, rawId)
  const returned = id !== undefined && readToken(payload, id, token) !== undefined
  return { live: await findLive(context, payload, id, req, where, returned), returned }
}

/** What the answers to a version have to be like for what happens afterwards. */
export const followUpsOf = ({ followUps, automatic }: Pick<VersionDoc, 'followUps' | 'automatic'>): unknown[] => [followUps, automatic].flatMap((list) => (Array.isArray(list) ? list : []))

/** The live form as visitors may see it: nothing about who gets an email or why. */
export function forVisitors(context: FormsContext, { form, latest, closed, payment }: NonNullable<FormLookup>, places?: PlacesNow): LiveForm {
  // Those that depend on a rule are left to the server, because the rule is nobody else's business.
  const checks = checksOf(followUpsOf(latest), context.options.followUps?.actions ?? [])
  return { id: form.id, version: latest.number, definition: latest.definition, maxFileBytes: maxFileBytes(context), ...(closed && { closed }), ...(payment && { payment }), ...(!closed && isCounted(context, form)), ...(Object.keys(checks).length > 0 && { checks }), ...(places && { places: { full: places.full, ...(latest.definition.places?.showLeft && { left: Object.fromEntries(places.left) }) } }) }
}

/** An id from a URL, in the one form the database uses, or undefined when it can't be an id. */
export const toId = ({ slugs }: FormsContext, payload: Payload, raw: unknown): number | string | undefined => toIdOf(slugs.forms, payload, raw)
export function toIdOf(collection: CollectionSlug, payload: Payload, raw: unknown): number | string | undefined {
  const type = payload.collections[collection]?.customIDType ?? payload.db.defaultIDType
  if (type === 'number') {
    const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : NaN
    return Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647 ? id : undefined
  }
  if (typeof raw !== 'string' || !/^[\w-]{1,64}$/.test(raw)) return
  if (payload.collections[collection]?.customIDType) return raw
  // These take an id in capitals too, and one form would count as several.
  if (isMongo(payload)) return /^[\da-f]{24}$/i.test(raw) ? raw.toLowerCase() : undefined
  return payload.db.name === 'postgres' ? raw.toLowerCase() : raw
}
