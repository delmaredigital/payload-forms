import type { ComponentType } from 'react'
import type { QuestionType } from '../core/index.js'
import type { FieldProps } from './fields.js'

/** The part of an extension that visitors get. Everything in it is public. */
export interface VisitorExtension {
  /** The same name as on the server. */
  name: string
  /** The same question types as on the server. */
  questionTypes?: readonly QuestionType[]
  /** How to show them, by type name. */
  components?: Record<string, ComponentType<FieldProps>>
  /** `{ brand: { label: 'Our font', stack: '"Inter", sans-serif' } }` */
  fonts?: Record<string, { label: string; stack: string }>
  /** Words of its own, such as what to say for its error codes. */
  messages?: Record<string, string>
}

interface Own {
  questionTypes?: readonly QuestionType[]
  components?: Record<string, ComponentType<FieldProps>>
  fonts?: Record<string, string>
  messages?: Record<string, string>
}

/** What extensions add, with the site's own settings on top. */
export function withVisitorExtensions(extensions: readonly VisitorExtension[] | undefined, { questionTypes, components, fonts, messages }: Own): Own {
  if (!extensions?.length) return { questionTypes, components, fonts, messages }
  return {
    questionTypes: [...extensions.flatMap((extension) => extension.questionTypes ?? []), ...(questionTypes ?? [])],
    components: Object.assign({}, ...extensions.map((extension) => extension.components), components),
    fonts: { ...Object.fromEntries(extensions.flatMap((extension) => Object.entries(extension.fonts ?? {}).map(([name, { stack }]) => [name, stack]))), ...fonts },
    messages: Object.assign({}, ...extensions.map((extension) => extension.messages), messages),
  }
}
