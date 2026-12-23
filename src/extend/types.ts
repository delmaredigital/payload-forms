import type { ComponentType, ReactNode } from 'react'
import type { TypeOptions } from '../builder/editor.js'
import type { Translations } from '../builder/translate.js'
import type { Answers, ExtensionCheck, FormDefinition, Question } from '../core/index.js'
import type { VisitorExtension } from '../react/extensions.js'
import type { Request } from '../admin/request.js'
import type { Template, Theme } from '../templates/index.js'

interface Editing {
  definition: FormDefinition
  /** The language being edited, on sites with several. */
  locale?: string
  readOnly: boolean
}
/** In the settings of a question. */
export interface QuestionPanelProps<Value = any> extends Editing {
  question: Question
  /** What this extension keeps on the question. Visitors can read it. */
  value: Value | undefined
  /** Replaces it. `undefined` removes it. */
  onChange: (value: Value | undefined) => void
}
/** In the settings of the form. */
export interface FormPanelProps<Value = any> extends Editing {
  /** What this extension keeps on the form. Visitors never see it. */
  value: Value | undefined
  onChange: (value: Value | undefined) => void
}
/** Beside an open response in the inbox. */
export interface ResponsePanelProps {
  form: number | string
  response: { id: number | string; /** `new`, `open` or `done`. There may be more later. */ status: string; /** The id of one of the form’s own stages. */ stage?: string | null; createdAt: string; locale?: string | null; /** By question id. Empty while they can't be decrypted. */ answers: Answers; /** The questions whose answers this person may not see. They may have been answered or not. */ withheld: readonly string[] }
  /** The version of the form that was answered. */
  definition: FormDefinition
  /** Calls the site's API as the signed-in user: `request('/people?limit=1')`. Never throws. */
  request: Request
  /** The address of a page in the admin panel: `adminURL('/collections/people/3')`. */
  adminURL: (path: string) => string
}

/** Around the list of pages and questions, while someone builds the form. */
export interface OutlinePanelProps extends Editing {
  /** The list as it is. Put it where you want it, add to it, or show your own instead. */
  children: ReactNode
  /** What is open in the settings: the id of a question or page, `welcome` or `confirmation`. */
  selected: string
  select: (id: string) => void
  /**
   * Moves a question one step up or down, or to a place counted without the
   * question itself. Returns false when it can't go there: a rule may only look
   * back. Editors are told why, and can undo a move.
   */
  move: (question: string, to: -1 | 1 | { page: string; index: number }) => boolean
}

/** The part of an extension that editors get. */
export interface AdminExtension<Settings = any, Value = any> {
  /** The same name as on the server. */
  name: string
  /** What editors see, such as the heading above its settings. */
  label: string
  /**
   * Its texts in other languages, by the English ones: `{ de: { 'Their name': 'Name' } }`.
   * For its panels, with `useT`, and for its label, the names it gives to
   * things and the messages of its `check`. They change nothing else.
   */
  translations?: Translations
  /** What visitors get, so the builder can show and test it. */
  visitor?: Omit<VisitorExtension, 'name'>
  /** Names, starting settings and settings panels for its question types, by their short names. */
  typeOptions?: Record<string, TypeOptions>
  /** Shown before the built-in ones. They name fonts, types and actions as forms store them: `your-extension/brand`. */
  themes?: readonly Theme[]
  templates?: readonly Template[]
  /** The same function as on the server, so editors see problems right away and can jump to them. */
  check?: ExtensionCheck<Settings>
  panels?: {
    question?: ComponentType<QuestionPanelProps<Value>>
    form?: ComponentType<FormPanelProps<Settings>>
    response?: ComponentType<ResponsePanelProps>
    outline?: ComponentType<OutlinePanelProps>
  }
}
