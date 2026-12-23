import { createContext, type ComponentType } from 'react'
import { fullName, withFullNames, type AnswerCheck, type QuestionType } from '../core/index.js'
import type { FieldProps } from './fields.js'
import type { Languages } from './texts.js'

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
  /** What to say for its own error codes. Only the site itself can change the built-in words. */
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

/** The languages of the whole site, from a `FormsProvider`. */
export const SiteLanguages = createContext<Languages | undefined>(undefined)

/** Question types as forms store them. */
export const typesOf = (extensions: readonly VisitorExtension[]): QuestionType[] =>
  extensions.flatMap(({ name, questionTypes }) => (questionTypes ?? []).map((type) => ({ ...type, name: fullName(name, type.name) })))

/** What extensions add, with the site's own settings on top. */
export function withVisitorExtensions(extensions: readonly VisitorExtension[] | undefined, { questionTypes, components, answerChecks, fonts, messages }: Own): Own {
  if (!extensions?.length) return { questionTypes, components, answerChecks, fonts, messages }
  const all = extensions.filter((extension, index) => {
    const first = extensions.find(({ name }) => name === extension.name)
    if (first !== extension) console.error(`[payload-forms] Two different extensions are called "${extension.name}". Only the first one is used.`)
    return first === extension && extensions.indexOf(extension) === index
  })
  const from = <T>(pick: (extension: VisitorExtension) => Readonly<Record<string, T>> | undefined): Record<string, T> => Object.assign({}, ...all.map((extension) => withFullNames(extension.name, pick(extension))))
  return {
    questionTypes: [...typesOf(all), ...(questionTypes ?? [])],
    components: { ...from(({ components }) => components), ...components },
    answerChecks: { ...from(({ answerChecks }) => answerChecks), ...answerChecks },
    fonts: { ...from(({ fonts }) => Object.fromEntries(Object.entries(fonts ?? {}).map(([key, { stack }]) => [key, stack]))), ...fonts },
    messages: { ...from(({ messages }) => messages), ...messages },
  }
}
