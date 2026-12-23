import type { CollectionConfig } from 'payload'
import { extensionData, fullName, isExtensionName, isShortName, ownError, validateFollowUps, withFullNames, type ActionInfo, type AnswerCheck, type ExtensionCheck, type FollowUp, type FormDefinition, type Question, type QuestionType, type QuestionTypes } from '../core/index.js'
import { isRecord } from '../core/util.js'
import type { FormAction } from './actions.js'
import type { FormsPluginOptions, SaveArgs, SaveResult, Slugs, VerifyArgs } from './options.js'

/**
 * Something that adds to payload-forms in one go: question types, actions,
 * settings and panels. This is the part that runs on the server. `admin` names
 * the part for the admin panel, and visitors get theirs through the form's own
 * `extensions` prop.
 *
 * Its types, actions and checks have short names here. Forms store them with the
 * name of the extension in front, such as `newsletter/subscribe`.
 */
export interface ServerExtension<Settings = any> {
  /**
   * Lowercase letters, digits and hyphens. Forms store it, so don't change it
   * later, and choose one nobody else would, such as the name of your package.
   */
  name: string
  /**
   * Counts up when the shape of something it keeps in forms changes, together
   * with `migrate`. Default: 1. For answers in a new shape, add a question type
   * with a new name instead: older answers stay as they were sent.
   */
  version?: number
  /** Brings older data up to date. It runs when a form is read, so keep it quick and free of side effects. `from` is the version the data has. */
  migrate?: {
    /** What it keeps on a form. */
    form?: (settings: any, from: number) => Settings
    /** What it keeps on a question. */
    question?: (value: any, from: number, question: Question) => unknown
    /** The settings of its question types, by their short name. */
    type?: (settings: Record<string, any>, from: number, type: string) => Record<string, unknown>
  }
  /** The path of the component you made with `createAdminExtension`, such as `your-package/admin#PeopleAdmin`. */
  admin?: string
  questionTypes?: readonly QuestionType[]
  /** What an answer has to be like to be used for an action. An input asks for one with `answerCheck`. Give visitors the same ones. */
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  /** More things editors can have happen after someone sends a form. */
  actions?: readonly FormAction<Settings>[]
  /**
   * Follow-ups for every response to a form, besides those an editor added. A
   * short name means an action of its own.
   * They are tried again and logged like all others. Runs when a form is
   * published, and what it returns stays with that version. Return an empty list
   * for forms this has nothing to do with.
   */
  followUps?: (form: { definition: FormDefinition; settings: Settings | undefined }) => readonly FollowUp[]
  /** Says why a form can't be published. Give the same function to `createAdminExtension`, and editors see it right away. */
  check?: ExtensionCheck<Settings>
  /** Return false to refuse a response or a file. All extensions and the site itself have to agree. */
  verify?: (args: VerifyArgs & { settings: Settings | undefined }) => boolean | Promise<boolean>
  /** Stores records of its own together with every response, like `submissions.save`. `settings` are the form's own, if it has any. */
  save?: (args: SaveArgs & { settings: Settings | undefined }) => SaveResult | Promise<SaveResult>
  /** Collections of its own. For anything else in the Payload config, ship a normal Payload plugin beside it. */
  collections?: readonly CollectionConfig[]
  /** Changes to the collections of payload-forms, for extra fields, hooks and endpoints. Runs in the order of the list, and the site's own `overrides` come last. */
  overrides?: Partial<Record<keyof Slugs, (collection: CollectionConfig) => CollectionConfig>>
}

const list = <T>(items: readonly T[] | undefined) => items ?? []

/** Gives everything in an extension the name it has in stored forms. */
function named(extension: ServerExtension, fail: (message: string) => never): ServerExtension {
  const { name, admin, version = 1, questionTypes, answerChecks, actions } = extension
  if (!isExtensionName(name)) fail(`"${String(name)}" can't be the name of an extension. Use lowercase letters, digits and hyphens.`)
  if (admin !== undefined && (typeof admin !== 'string' || !admin.trim())) fail(`\`admin\` of the extension "${name}" must be the path of a component, such as "your-package/admin#PeopleAdmin".`)
  if (!Number.isInteger(version) || version < 1) fail(`\`version\` of the extension "${name}" must be a whole number from 1.`)
  if (version > 1 && !isRecord(extension.migrate)) fail(`The extension "${name}" is at version ${version}, so it needs \`migrate\` to say how to read what older versions stored.`)
  for (const [what, names] of [['question type', list(questionTypes).map(({ name }) => name)], ['action', list(actions).map(({ name }) => name)], ['answer check', Object.keys(answerChecks ?? {})]] as const) {
    names.forEach((own, index) => {
      if (!isShortName(own)) fail(`"${String(own)}" can't be the name of the ${what} of the extension "${name}". Use up to 40 letters, digits and hyphens.`)
      if (names.indexOf(own) !== index) fail(`The extension "${name}" adds the ${what} "${own}" twice.`)
    })
  }
  const own = new Set(list(questionTypes).map((type) => type.name))
  return {
    ...extension,
    questionTypes: list(questionTypes).map((type) => ({ ...type, name: fullName(name, type.name) })),
    answerChecks: withFullNames(name, answerChecks),
    ...(extension.save && { save: async (args: Parameters<NonNullable<ServerExtension['save']>>[0]) => {
      const wrong = await extension.save!(args)
      return wrong && Object.fromEntries(Object.entries(wrong).map(([question, error]) => [question, ownError(name, error)]))
    } }),
    actions: list(actions).map((action) => ({
      ...action, name: fullName(name, action.name),
      ...(action.inputs && { inputs: action.inputs.map((input) => ({
        ...input,
        ...(input.types && { types: input.types.map((type) => (own.has(type) ? fullName(name, type) : type)) }),
        ...(input.answerCheck && { answerCheck: input.answerCheck.includes('/') ? input.answerCheck : fullName(name, input.answerCheck) }),
      })) }),
    })),
  }
}

/** Puts everything the extensions add where the site's own options are. */
export function applyExtensions(options: FormsPluginOptions): FormsPluginOptions {
  const fail = (message: string): never => { throw new Error(`[payload-forms] ${message}`) }
  const extensions = list(options.extensions).map((extension) => named(extension, fail))
  extensions.forEach(({ name }, index) => { if (extensions.findIndex((other) => other.name === name) !== index) fail(`The extension "${name}" is there twice.`) })

  // A slash means that something belongs to an extension, so the site can't use one for its own.
  const own = new Set<string>()
  for (const { name } of list(options.followUps?.actions)) {
    if (own.has(name)) fail('Two follow-up actions have the same name.')
    own.add(name)
    if (name.includes('/')) fail(`The action "${name}" can't have a slash in its name. Only those of extensions have one.`)
  }
  const added = new Set(extensions.flatMap(({ questionTypes }) => list(questionTypes)).map(({ name }) => name))
  // Replacing a type is up to the site alone. It does so by the full name.
  for (const { name } of list(options.questionTypes)) if (name.includes('/') && !added.has(name)) fail(`No extension adds the question type "${name}", so it can't be replaced.`)
  for (const name of Object.keys(options.answerChecks ?? {})) if (name.includes('/')) fail(`The answer check "${name}" can't have a slash in its name. Only those of extensions have one.`)
  const answerChecks = Object.assign({}, ...extensions.map((extension) => extension.answerChecks), options.answerChecks) as Record<string, AnswerCheck>
  const actions = [...extensions.flatMap(({ actions }) => list(actions)), ...list(options.followUps?.actions)]
  for (const { name, inputs } of actions) for (const { answerCheck } of list(inputs)) if (answerCheck && !Object.hasOwn(answerChecks, answerCheck)) fail(`The action "${name}" asks for the answer check "${answerCheck}", which isn't there.`)
  if (!extensions.length) return options

  const overrides: FormsPluginOptions['overrides'] = {}
  for (const change of [...extensions.map(({ overrides }) => overrides), options.overrides]) {
    for (const [key, next] of Object.entries(change ?? {}) as [keyof Slugs, (collection: CollectionConfig) => CollectionConfig][]) {
      const before = overrides[key]
      overrides[key] = before ? (collection) => next(before(collection)) : next
    }
  }
  return {
    ...options, extensions, overrides, answerChecks,
    questionTypes: [...extensions.flatMap(({ questionTypes }) => list(questionTypes)), ...list(options.questionTypes)],
    followUps: { ...options.followUps, actions },
  }
}

/**
 * What extensions want to happen after every response, and why it can't. Worked
 * out when the form is published and kept with it, so that a mistake or a removed
 * extension later shows up as a failed follow-up instead of nothing at all.
 */
export function planAutomatic(options: FormsPluginOptions, { definition, extensions: data }: { definition: FormDefinition; extensions?: unknown }, types: QuestionTypes, actions: readonly ActionInfo[]) {
  const planned: FollowUp[] = []
  const problems: string[] = []
  for (const { name, followUps } of list(options.extensions)) {
    try {
      // Copies, so that none of them can change the form, or what another one has said.
      const wanted = structuredClone([...followUps?.({ definition: structuredClone(definition), settings: structuredClone(extensionData(data, name)) as never }) ?? []]).map((followUp) =>
        // A short name is always one of its own. Another action could otherwise step in once its own is gone.
        (followUp?.type === 'action' && !String(followUp.action).includes('/') ? { ...followUp, action: fullName(name, followUp.action) } as FollowUp : followUp))
      problems.push(...validateFollowUps(wanted, definition, types, actions).map(({ message }) => message.replace(/^Follow-up \d+: /, `The extension "${name}" can’t do its part: `)))
      planned.push(...wanted)
    } catch (error) {
      problems.push(`The extension "${name}" couldn’t say what happens after a response: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
  }
  return { planned, problems }
}
