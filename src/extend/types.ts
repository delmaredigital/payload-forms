import type { ComponentType } from 'react'
import type { TypeOptions } from '../builder/editor.js'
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
  response: { id: number | string; /** `new` or `done` now. There may be more later. */ status: string; createdAt: string; locale?: string | null; /** By question id. Empty while they can't be decrypted. */ answers: Answers }
  /** The version of the form that was answered. */
  definition: FormDefinition
  /** Calls the site's API as the signed-in user: `request('/people?limit=1')`. Never throws. */
  request: Request
  /** The address of a page in the admin panel: `adminURL('/collections/people/3')`. */
  adminURL: (path: string) => string
}

/** The part of an extension that editors get. */
export interface AdminExtension {
  /** The same name as on the server. */
  name: string
  /** What editors see, such as the heading above its settings. */
  label: string
  /** What visitors get, so the builder can show and test it. */
  visitor?: Omit<VisitorExtension, 'name'>
  /** Names, starting settings and settings panels for its question types. */
  typeOptions?: Record<string, TypeOptions>
  /** Shown before the built-in ones. */
  themes?: readonly Theme[]
  templates?: readonly Template[]
  /** The same function as on the server, so editors see problems right away and can jump to them. */
  check?: ExtensionCheck
  panels?: {
    question?: ComponentType<QuestionPanelProps>
    form?: ComponentType<FormPanelProps>
    response?: ComponentType<ResponsePanelProps>
  }
}
