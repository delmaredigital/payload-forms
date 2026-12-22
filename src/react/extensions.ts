import { createContext, type ComponentType } from 'react'
import { fullName, withFullNames, type AnswerCheck, type QuestionType } from '../core/index.js'
import type { FieldProps } from './fields.js'
import { defaultTexts } from './texts.js'

/**
 * The part of an extension that visitors get. Everything in it is public. Names
 * are short here, and forms store them with the name of the extension in front.
 */
export interface VisitorExtension {
  /** The same name as on the server. */
  name: string
  /** The same question types as on the server. */
  questionTypes?: readonly QuestionType[]
  /** How to show them, by the short name of the type. */
  components?: Record<string, ComponentType<FieldProps>>
  /** The same checks as on the server, so visitors hear about a problem before they send the form. */
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  /** `{ brand: { label: 'Our font', stack: '"Inter", sans-serif' } }` */
  fonts?: Record<string, { label: string; stack: string }>
  /** Words of its own, such as what to say for its error codes. Only the site itself can change the built-in ones. */
  messages?: Record<string, string>
}

interface Own {
  questionTypes?: readonly QuestionType[]
  components?: Record<string, ComponentType<FieldProps>>
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  fonts?: Record<string, string>
  messages?: Record<string, string>
}

/** The extensions of the whole site, from a `FormsProvider`. */
export const SiteExtensions = createContext<readonly VisitorExtension[]>([])

/** Question types as forms store them. */
export const typesOf = (extensions: readonly VisitorExtension[]): QuestionType[] =>
  extensions.flatMap(({ name, questionTypes }) => (questionTypes ?? []).map((type) => ({ ...type, name: fullName(name, type.name) })))

/** What extensions add, with the site's own settings on top. */
export function withVisitorExtensions(extensions: readonly VisitorExtension[] | undefined, { questionTypes, components, answerChecks, fonts, messages }: Own): Own {
  if (!extensions?.length) return { questionTypes, components, answerChecks, fonts, messages }
  const words: Record<string, string> = {}
  for (const { name, messages: added } of extensions) {
    for (const [key, text] of Object.entries(added ?? {})) {
      // The words every form uses are not for one extension to change, and neither are those of another.
      if (Object.hasOwn(defaultTexts, key) || Object.hasOwn(words, key)) console.error(`[payload-forms] The extension "${name}" can’t change the message "${key}", because it is ${Object.hasOwn(defaultTexts, key) ? 'built in' : 'from another extension'}.`)
      else words[key] = text
    }
  }
  return {
    questionTypes: [...typesOf(extensions), ...(questionTypes ?? [])],
    components: Object.assign({}, ...extensions.map(({ name, components }) => withFullNames(name, components)), components),
    answerChecks: Object.assign({}, ...extensions.map(({ name, answerChecks }) => withFullNames(name, answerChecks)), answerChecks),
    fonts: Object.assign({}, ...extensions.map(({ name, fonts }) => withFullNames(name, Object.fromEntries(Object.entries(fonts ?? {}).map(([key, { stack }]) => [key, stack])))), fonts),
    messages: { ...words, ...messages },
  }
}
