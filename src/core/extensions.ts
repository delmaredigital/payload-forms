import type { FormDefinition, QuestionTypes } from './types.js'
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
