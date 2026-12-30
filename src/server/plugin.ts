import type { Payload, Plugin, PayloadRequest, Where } from 'payload'
import { createQuestionTypes } from '../core/index.js'
import { addedFields } from './access.js'
import { createCollections, deleteLeftovers } from './collections.js'
import { deleteOldCounts } from './counts.js'
import { exactly } from './exactly.js'
import { applyExtensions } from './extensions.js'
import { deleteAbandonedFiles } from './files.js'
import { deleteExpired, deliver, deliverDue, noteEmails } from './followUps.js'
import { labelsOf } from './labels.js'
import { findFor, forVisitors } from './live.js'
import { release } from './locks.js'
import { alone } from './mongo.js'
import { RETURN, settleOverdue } from './payments.js'
import { placesNow, tidyRegisters } from './places.js'
import { puckForms } from './puck.js'
import { settleStarted } from './responses.js'
import { savesTogether } from './together.js'
import type { FormsContext, FormsPluginOptions, LiveForm } from './options.js'

/** Without `uploads` there is no place for files, so no question can ask for them. */
function questionTypes({ questionTypes, uploads }: FormsPluginOptions) {
  const types = createQuestionTypes(questionTypes)
  return uploads || questionTypes?.some(({ name }) => name === 'file') ? types : new Map([...types].filter(([name]) => name !== 'file'))
}

const CONTEXTS = Symbol.for('@delmaredigital/payload-forms/contexts')
// On globalThis, because Next.js can load this file more than once while all copies share one Payload.
const shared = globalThis as { [CONTEXTS]?: WeakMap<object, FormsContext> }
const contexts = (shared[CONTEXTS] ??= new WeakMap())
const MARK = '@delmaredigital/payload-forms'

export const formsPlugin = (given: FormsPluginOptions = {}): Plugin => (config) => {
  const options = applyExtensions(given)
  const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', locks: 'form-locks', places: 'form-places', counts: 'form-counts', files: 'form-files', ...options.slugs } as FormsContext['slugs']
  for (const [name, slug] of Object.entries(slugs)) {
    if ((name === 'files' && !options.uploads) || (name === 'counts' && options.insights === false)) continue
    if (config.collections?.some((collection) => collection.slug === slug)) {
      throw new Error(`[payload-forms] There is already a collection called "${slug}". Choose another name with the \`slugs\` option.`)
    }
  }
  // The same choice that Payload makes.
  const users = (config.admin?.user ?? config.collections?.find(({ auth }) => auth)?.slug ?? 'users') as FormsContext['users']
  const context: FormsContext = { options, slugs, users, types: questionTypes(options), custom: new Set(options.questionTypes?.map(({ name }) => name)), fields: new Map(), labels: labelsOf(config.i18n) }
  const mark = {}
  contexts.set(mark, context)
  const extensions = options.extensions ?? []
  // Their panels reach the builder and the inbox through a provider each, so Payload finds them like any other component.
  const providers = options.builder === false ? [] : extensions.flatMap(({ admin }) => admin ?? [])
  const collections = [...(config.collections ?? []), ...createCollections(context)]
  for (const { name, collections: added } of extensions) for (const collection of added ?? []) {
    if (collections.some(({ slug }) => slug === collection.slug)) throw new Error(`[payload-forms] The extension "${name}" adds the collection "${collection.slug}", which is there already.`)
    collections.push(collection)
  }
  return {
    ...config, ...(context.labels.i18n && { i18n: context.labels.i18n }),
    onInit: async (payload) => {
      // First, because the site may replace it.
      noteEmails(payload)
      await config.onInit?.(payload)
      warnAboutTwins(context, payload)
      if (savesTogether(options)) await needTransactions(payload)
    },
    collections, custom: {
      ...config.custom, [MARK]: mark,
      // Only the API asks `access.respond`, so with it every form is loaded from there.
      ...(options.puckBlock !== false && !options.access?.respond && { puckServerIntegrations: [...((config.custom?.puckServerIntegrations as unknown[] | undefined) ?? []), puckForms(options.puckBlock ?? 'Form', [slugs.forms, ...new Set(options.choiceSources?.map(({ collection }) => collection))])] }),
    },
    ...(providers.length > 0 && { admin: { ...config.admin, components: { ...config.admin?.components, providers: [...(config.admin?.components?.providers ?? []), ...providers] } } }),
  }
}

/**
 * Tries waiting follow-ups again, looks after payments nobody told us about, and deletes responses their form no longer
 * keeps. Run it every few minutes, from a cron route or a Payload job.
 */
export async function runFormTasks(payload: Payload, { limit = 50 }: { limit?: number } = {}): Promise<{ sent: number; failed: number; deleted: number }> {
  const context = contextOf(payload)
  await settleStarted(context, payload)
  const paid = { sent: 0, failed: 0 }
  for (const id of await settleOverdue(context, payload, { limit })) paid[(await deliver(context, payload, id)) === 'sent' ? 'sent' : 'failed']++
  await tidyRegisters(context, payload)
  await deleteAbandonedFiles(context, payload)
  await deleteLeftovers(context, payload)
  await deleteOldCounts(context, payload)
  // Long after anyone could still be working on the same thing.
  await release(payload, context.slugs.locks, { olderThan: new Date(Date.now() - 86_400_000) })
  const { sent, failed } = await deliverDue(context, payload, limit)
  return { sent: sent + paid.sent, failed: failed + paid.failed, deleted: await deleteExpired(context, payload) }
}

export function contextOf(payload: Payload): FormsContext {
  const context = contexts.get((payload.config.custom?.[MARK] as object | undefined) ?? {})
  if (!context) throw new Error('[payload-forms] Add formsPlugin() to your Payload config first.')
  return context
}

/** As Next.js gives them to a page. */
type SearchParams = Readonly<Record<string, string | string[] | undefined>>
/**
 * The live version of a published form, for a server component. Returns null
 * when the form does not exist, is not published or is closed. It does not run
 * `access.respond`: check that yourself if you use it.
 *
 * Pass the `searchParams` of your page on forms that ask for money. Someone who
 * comes back from paying then sees how that went, also when the form has closed
 * since. What the address says is checked.
 *
 * On a site for several tenants, say whose form it has to be, or a page of one
 * can show a form of another: `{ where: { tenant: { equals: tenant.id } } }`.
 */
export async function getLiveForm(payload: Payload, id: number | string, { req, where, searchParams }: { req?: PayloadRequest; where?: Where; searchParams?: SearchParams | Promise<SearchParams> } = {}): Promise<LiveForm | null> {
  const context = contextOf(payload)
  const { live, returned } = await findFor(context, payload, id, (await searchParams)?.[RETURN], req, where)
  return live && (!live.closed || returned) ? forVisitors(context, live, await placesNow(context, payload, live.form.id, live.latest)) : null
}

/**
 * Deletes forms together with their responses and files, which can't be undone.
 * For when a tenant leaves: Payload alone keeps forms that have responses.
 * It checks no access, so call it from code that has. If it fails halfway, what
 * is deleted stays deleted, and calling it again goes on with the rest.
 */
export async function deleteForms(payload: Payload, { where, req }: { where: Where; req?: PayloadRequest }): Promise<{ forms: number; responses: number }> {
  const { slugs } = contextOf(payload)
  const full = { depth: 0, trash: true, req, overrideAccess: true } as const
  const { docs } = await payload.find({ collection: slugs.forms, where: await exactly(req ?? { payload }, slugs.forms, where), pagination: false, select: {}, ...full })
  const count = { forms: 0, responses: 0 }
  // One form after the other, so that a problem with one says which it was.
  for (const { id } of docs as { id: number | string }[]) {
    for (;;) {
      // A few at a time: MongoDB ends a transaction that takes longer than a minute.
      const { docs: next } = await payload.find({ collection: slugs.responses, where: { form: { equals: id } }, limit: 50, pagination: false, select: {}, ...full })
      if (!next.length) break
      const responses = await payload.delete({ collection: slugs.responses, where: { id: { in: next.map((doc) => (doc as { id: string }).id) } }, ...full, ...alone(payload) })
      const [problem] = responses.errors
      if (problem) throw new Error(`[payload-forms] could not delete the responses to form ${id}: ${problem.message}`)
      count.responses += responses.docs.length
    }
    await payload.delete({ collection: slugs.forms, id, ...full })
    count.forms++
  }
  return count
}

/** Without them, half of it could stay behind, and nobody would know. Better to say so before the first visitor comes. */
async function needTransactions({ db }: Payload) {
  const transaction = await db.beginTransaction?.()
  if (transaction) return db.rollbackTransaction(transaction)
  throw new Error('[payload-forms] `save` needs a database with transactions. For SQLite, set `transactionOptions: {}` on the adapter. For MongoDB, connect to a replica set and name it in the URL: `replicaSet=…`. If your database has none, use an action of `followUps` instead.')
}

/** Responses are written without a signed-in user, so nobody could fill in such a field, and forms could not be published. */
function warnAboutTwins({ slugs, fields }: FormsContext, payload: Payload) {
  const added = (slug: string) => { const config = payload.collections[slug as keyof typeof payload.collections]?.config; return config ? addedFields(config, fields.get(slug)) : [] }
  const onForms = added(slugs.forms)
  for (const slug of [slugs.versions, slugs.responses, slugs.deliveries, slugs.files]) {
    const twins = added(slug).filter((name) => onForms.includes(name))
    if (twins.length) payload.logger.warn({ msg: `[payload-forms] "${slug}" has the field ${twins.map((name) => `"${name}"`).join(', ')}, like "${slugs.forms}". If a multi-tenant plugin added it, list only "${slugs.forms}" there: what belongs to a form follows it by itself.` })
  }
}
