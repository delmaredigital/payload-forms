import type { AnswerCheck, AnswerError, FormDefinition, Question, QuestionTypes } from './types.js'
import { isRecord, own } from './util.js'

export interface ExtensionIssue {
  message: string
  /** The page or question the builder should point at. Without it, the builder points at its settings. */
  id?: string
}

/** Everything an extension may want to look at before a form is published. */
export interface ExtensionCheckArgs<Settings = any> {
  definition: FormDefinition
  /** What the extension keeps on the form. Undefined until an editor sets something. */
  settings: Settings | undefined
  types: QuestionTypes
}

/** Says why a form can't be published. Runs in the browser and again on the server, so keep it free of secrets. */
export type ExtensionCheck<Settings = any> = (args: ExtensionCheckArgs<Settings>) => readonly ExtensionIssue[] | void

/** Short and plain, because it is a key in stored forms. */
export const isExtensionName = (name: unknown): name is string => typeof name === 'string' && /^[a-z][a-z0-9-]{0,49}$/.test(name)

/**
 * What an extension calls something is short, and what forms store is unique:
 * `subscribe` of the extension `newsletter` is stored as `newsletter/subscribe`.
 * So it can't get in the way of the site or of another extension, and nothing
 * else can ever take over what was stored for it.
 */
export const fullName = (extension: string, name: string): string => `${extension}/${name}`
/** The extension something belongs to, by its stored name. Undefined for what is built in or the site's own. */
export const extensionOf = (name: string): string | undefined => (name.includes('/') ? name.slice(0, name.indexOf('/')) : undefined)
/** What can come after the slash. */
export const isShortName = (name: unknown): name is string => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)
/** Puts the extension in front of the keys. */
export const withFullNames = <T>(extension: string, record: Readonly<Record<string, T>> | undefined): Record<string, T> =>
  Object.fromEntries(Object.entries(record ?? {}).map(([name, value]) => [fullName(extension, name), value]))

/** The key beside the settings of all extensions that says which version each is. No extension can be called that. */
export const VERSIONS = '$versions'

/**
 * Turns the names of the checks each question has to pass into what
 * `evaluateForm` takes. A check this side doesn't have is left to the server.
 */
export const checkAnswers = (names: Readonly<Record<string, readonly string[]>> | undefined, checks: Readonly<Record<string, AnswerCheck>> | undefined) =>
  (question: Question, value: unknown): AnswerError | undefined => {
    for (const name of own(names ?? {}, question.id) ?? []) {
      try {
        const error = own(checks ?? {}, name)?.(value, question)
        if (error) return error
      } catch (error) {
        // A mistake in it must not keep anyone from sending the form.
        console.error(`[payload-forms] the answer check "${name}" failed: ${error instanceof Error ? error.name : 'unknown error'}`)
      }
    }
  }

/** What an extension keeps on a form or a question. */
export const extensionData = (data: unknown, name: string): unknown => (isRecord(data) ? own(data, name) ?? undefined : undefined)

/** Runs the checks of all extensions on a form that is valid by itself. */
export function checkExtensions(extensions: readonly { name: string; check?: ExtensionCheck }[], data: unknown, definition: FormDefinition, types: QuestionTypes): ExtensionIssue[] {
  return extensions.flatMap(({ name, check }) => {
    try {
      return check?.({ definition, settings: extensionData(data, name), types }) ?? []
    } catch (error) {
      // Publishing something nobody could check would be worse than not publishing.
      return [{ message: `The extension "${name}" couldn’t check this form: ${error instanceof Error ? error.message : 'unknown error'}` }]
    }
  })
}
