import type { CollectionConfig, Config, Payload } from 'payload'
import { extensionData, isExtensionName, validateFollowUps, type ActionInfo, type ExtensionCheck, type FollowUp, type FormDefinition, type QuestionType, type QuestionTypes } from '../core/index.js'
import type { FormAction } from './actions.js'
import { safeMessage } from './log.js'
import type { FormsContext, FormsPluginOptions, Slugs, VerifyArgs } from './options.js'

/**
 * Something that adds to payload-forms in one go: question types, actions,
 * settings and panels. This is the part that runs on the server. `admin` names
 * the part for the admin panel, and visitors get theirs through the form's own
 * `extensions` prop.
 */
export interface ServerExtension<Settings = any> {
  /** Lowercase letters, digits and hyphens. It is stored in forms, so don't change it later. */
  name: string
  /** The path of the component you made with `createAdminExtension`, such as `/forms/people/admin#PeopleAdmin`. */
  admin?: string
  questionTypes?: readonly QuestionType[]
  /** More things editors can have happen after someone sends a form. */
  actions?: readonly FormAction[]
  /**
   * Follow-ups for every response to a form, besides those an editor added.
   * They are stored with the response and tried again like all others. Return
   * an empty list for forms this has nothing to do with.
   */
  followUps?: (form: { definition: FormDefinition; settings: Settings | undefined }) => readonly FollowUp[]
  /** Says why a form can't be published. Give the same function to `createAdminExtension`, and editors see it right away. */
  check?: ExtensionCheck<Settings>
  /** Return false to refuse a response or a file. All extensions and the site itself have to agree. */
  verify?: (args: VerifyArgs & { settings: Settings | undefined }) => boolean | Promise<boolean>
  /** Changes to the collections of payload-forms, for extra fields, hooks and endpoints. The site's own `overrides` come last. */
  collections?: Partial<Record<keyof Slugs, (collection: CollectionConfig) => CollectionConfig>>
  /** Changes to the rest of the Payload config, such as a collection of your own. The collections of payload-forms are already in it. */
  config?: (config: Config) => Config
}

const list = <T>(items: readonly T[] | undefined) => items ?? []

/** Puts everything the extensions add where the site's own options are. What the site itself says wins. */
export function applyExtensions(options: FormsPluginOptions): FormsPluginOptions {
  const extensions = list(options.extensions)
  const fail = (message: string): never => { throw new Error(`[payload-forms] ${message}`) }
  const names = new Set<string>()
  const types = new Map<string, string>()
  const actions = new Map<string, string>()
  for (const { name, admin, questionTypes, actions: added } of extensions) {
    if (!isExtensionName(name)) fail(`"${String(name)}" can't be the name of an extension. Use lowercase letters, digits and hyphens.`)
    if (names.has(name)) fail(`The extension "${name}" is there twice.`)
    names.add(name)
    if (admin !== undefined && (typeof admin !== 'string' || !admin.trim())) fail(`\`admin\` of the extension "${name}" must be the path of a component, such as "/forms/people/admin#PeopleAdmin".`)
    for (const type of list(questionTypes)) {
      const other = types.get(type.name)
      if (other) fail(`The extensions "${other}" and "${name}" both add the question type "${type.name}".`)
      types.set(type.name, name)
    }
    for (const action of list(added)) {
      const other = actions.get(action.name)
      if (other) fail(other === name ? `The extension "${name}" adds the action "${action.name}" twice.` : `The extensions "${other}" and "${name}" both add the action "${action.name}".`)
      actions.set(action.name, name)
    }
  }
  const own = new Set<string>()
  for (const { name } of list(options.followUps?.actions)) {
    if (own.has(name)) fail('Two follow-up actions have the same name.')
    own.add(name)
    if (actions.has(name)) fail(`The action "${name}" is there twice: in your own options and in the extension "${actions.get(name)}".`)
  }
  if (!extensions.length) return options
  const overrides: FormsPluginOptions['overrides'] = {}
  for (const change of [...extensions.map(({ collections }) => collections), options.overrides]) {
    for (const [key, next] of Object.entries(change ?? {}) as [keyof Slugs, (collection: CollectionConfig) => CollectionConfig][]) {
      const before = overrides[key]
      overrides[key] = before ? (collection) => next(before(collection)) : next
    }
  }
  return {
    ...options, overrides,
    questionTypes: [...extensions.flatMap(({ questionTypes }) => list(questionTypes)), ...list(options.questionTypes)],
    followUps: { ...options.followUps, actions: [...extensions.flatMap(({ actions }) => list(actions)), ...list(options.followUps?.actions)] },
  }
}

/** What the extension behind an action keeps on this version of the form. */
export function settingsForAction({ options }: FormsContext, action: string, data: unknown): unknown {
  const owner = options.extensions?.find(({ actions }) => actions?.some(({ name }) => name === action))
  return owner && extensionData(data, owner.name)
}

interface Published { definition: FormDefinition; extensions?: unknown }

/** The follow-ups that extensions add by themselves. */
export function automaticFollowUps({ options }: FormsContext, payload: Payload, { definition, extensions: data }: Published): FollowUp[] {
  return list(options.extensions).flatMap(({ name, followUps }) => {
    try {
      return followUps?.({ definition, settings: extensionData(data, name) }) ?? []
    } catch (error) {
      // Checked when the form was published, so this is rare. The response matters more.
      payload.logger.error({ msg: `[payload-forms] the extension "${name}" could not say what happens after a response: ${safeMessage(error)}` })
      return []
    }
  })
}

/** Problems in the follow-ups extensions add, found before the form is published. */
export function checkAutomaticFollowUps(options: FormsPluginOptions, { definition, extensions: data }: Published, types: QuestionTypes, actions: readonly ActionInfo[]): string[] {
  return list(options.extensions).flatMap(({ name, followUps }) => {
    try {
      const planned = followUps?.({ definition, settings: extensionData(data, name) })
      return planned?.length ? validateFollowUps(planned, definition, types, actions).map(({ message }) => message.replace(/^Follow-up \d+: /, `The extension "${name}" can’t do its part: `)) : []
    } catch (error) {
      return [`The extension "${name}" couldn’t say what happens after a response: ${error instanceof Error ? error.message : 'unknown error'}`]
    }
  })
}
