import type { Payload, Plugin, PayloadRequest } from 'payload'
import { createQuestionTypes } from '../core/index.js'
import { createCollections } from './collections.js'
import { findLive } from './live.js'
import type { FormsContext, FormsPluginOptions, LiveForm } from './options.js'

const CONTEXTS = Symbol.for('@delmaredigital/payload-forms/contexts')
// On globalThis, because Next.js can load this file more than once while all copies share one Payload.
const shared = globalThis as { [CONTEXTS]?: WeakMap<object, FormsContext> }
const contexts = (shared[CONTEXTS] ??= new WeakMap())
const MARK = '@delmaredigital/payload-forms'

export const formsPlugin = (options: FormsPluginOptions = {}): Plugin => (config) => {
  const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', ...options.slugs } as FormsContext['slugs']
  for (const slug of Object.values(slugs)) {
    if (config.collections?.some((collection) => collection.slug === slug)) {
      throw new Error(`[payload-forms] There is already a collection called "${slug}". Choose another name with the \`slugs\` option.`)
    }
  }
  const context: FormsContext = { options, slugs, types: createQuestionTypes(options.questionTypes) }
  const mark = {}
  contexts.set(mark, context)
  return {
    ...config,
    collections: [...(config.collections ?? []), ...createCollections(context)],
    custom: { ...config.custom, [MARK]: mark },
  }
}

/**
 * The live version of a published form, for a server component. Returns null
 * when the form does not exist, is not published or is closed. It does not run
 * `access.respond`: check that yourself if you use it.
 */
export async function getLiveForm(payload: Payload, id: number | string, req?: PayloadRequest): Promise<LiveForm | null> {
  const context = contexts.get((payload.config.custom?.[MARK] as object | undefined) ?? {})
  if (!context) throw new Error('[payload-forms] Add formsPlugin() to your Payload config first.')
  const live = await findLive(context, payload, id, req)
  return live && !live.closed ? { id: live.form.id, version: live.latest.number, definition: live.latest.definition } : null
}

