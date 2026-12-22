import type { Payload, Plugin, PayloadRequest } from 'payload'
import { createQuestionTypes } from '../core/index.js'
import { createCollections } from './collections.js'
import { applyExtensions } from './extensions.js'
import { deleteAbandonedFiles, maxFileBytes } from './files.js'
import { deleteExpired, deliverDue } from './followUps.js'
import { findLive } from './live.js'
import { release } from './locks.js'
import { settleStarted } from './responses.js'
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
  const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', locks: 'form-locks', files: 'form-files', ...options.slugs } as FormsContext['slugs']
  for (const [name, slug] of Object.entries(slugs)) {
    if (name === 'files' && !options.uploads) continue
    if (config.collections?.some((collection) => collection.slug === slug)) {
      throw new Error(`[payload-forms] There is already a collection called "${slug}". Choose another name with the \`slugs\` option.`)
    }
  }
  const context: FormsContext = { options, slugs, types: questionTypes(options) }
  const mark = {}
  contexts.set(mark, context)
  const extensions = options.extensions ?? []
  // Their panels reach the builder and the inbox through a provider each, so Payload finds them like any other component.
  const providers = options.builder === false ? [] : extensions.flatMap(({ admin }) => admin ?? [])
  let next: typeof config = {
    ...config,
    collections: [...(config.collections ?? []), ...createCollections(context)],
    ...(providers.length > 0 && { admin: { ...config.admin, components: { ...config.admin?.components, providers: [...(config.admin?.components?.providers ?? []), ...providers] } } }),
  }
  for (const extension of extensions) {
    if (extension.config) next = extension.config(next)
    if (!next || !Array.isArray(next.collections)) throw new Error(`[payload-forms] \`config\` of the extension "${extension.name}" has to return the config.`)
  }
  return { ...next, custom: { ...next.custom, [MARK]: mark } }
}

/**
 * Tries waiting follow-ups again and deletes responses their form no longer
 * keeps. Run it every few minutes, from a cron route or a Payload job.
 */
export async function runFormTasks(payload: Payload, { limit = 50 }: { limit?: number } = {}): Promise<{ sent: number; failed: number; deleted: number }> {
  const context = contextOf(payload)
  await settleStarted(context, payload)
  await deleteAbandonedFiles(context, payload)
  // Long after anyone could still be working on the same thing.
  await release(payload, context.slugs.locks, { olderThan: new Date(Date.now() - 86_400_000) })
  return { ...(await deliverDue(context, payload, limit)), deleted: await deleteExpired(context, payload) }
}

function contextOf(payload: Payload): FormsContext {
  const context = contexts.get((payload.config.custom?.[MARK] as object | undefined) ?? {})
  if (!context) throw new Error('[payload-forms] Add formsPlugin() to your Payload config first.')
  return context
}

/**
 * The live version of a published form, for a server component. Returns null
 * when the form does not exist, is not published or is closed. It does not run
 * `access.respond`: check that yourself if you use it.
 */
export async function getLiveForm(payload: Payload, id: number | string, req?: PayloadRequest): Promise<LiveForm | null> {
  const context = contextOf(payload)
  const live = await findLive(context, payload, id, req)
  return live && !live.closed ? { id: live.form.id, version: live.latest.number, definition: live.latest.definition, maxFileBytes: maxFileBytes(context) } : null
}

