import { createContext, useContext, type ComponentType } from 'react'
import type { FormDefinition, FormImage, LocalizedText, QuestionTypes } from '../core/index.js'
import type { FormContext } from '../react/fields.js'
import type { AdminExtension } from '../extend/types.js'
import type { Words } from './meta.js'
import type { Moved } from './ops.js'

/** What is open in the settings panel: the id of a question or page, or one of the two extra pages. */
export type Selection = string | 'welcome' | 'confirmation'

/** What a collection offers, or why that can't be said. */
export interface Offered { choices?: { id: string; label: LocalizedText; price?: number }[]; problem?: string }

/** How a question type of your own appears in the builder. */
export interface TypeOptions {
  /** Its name for editors. */
  label?: string
  /** The settings a new question starts with. */
  settings?: Record<string, unknown>
  /** Lets editors change the settings. `onChange` takes only what changed. */
  Settings?: ComponentType<{ settings: Record<string, any>; onChange: (changes: Record<string, unknown>) => void }>
}

export interface Editor {
  definition: FormDefinition
  types: QuestionTypes
  typeOptions: Record<string, TypeOptions>
  words: Words
  context: FormContext
  fonts: Record<string, { label: string; stack: string }>
  selected: Selection
  select: (id: Selection) => void
  edit: (change: (definition: FormDefinition) => FormDefinition, tag?: string) => void
  /** Applies a move, or says why it can't be done. Returns whether it was. */
  move: (moved: Moved | undefined) => boolean
  notify: (message: string) => void
  /** The text of the language being edited, and the default language's as a hint. */
  read: (text: LocalizedText | undefined) => { value: string; hint: string }
  write: (text: LocalizedText | undefined, value: string) => LocalizedText
  /** Opens the site's media library. Missing when the site has none. */
  openLibrary?: (onPick: (image: FormImage) => void) => void
  extensions: readonly AdminExtension[]
  readOnly: boolean
  /** Whether the site says who sees restricted answers. */
  canRestrict: boolean
  /** The collections of the site that choices can come from. */
  sources: readonly { name: string; label: string }[]
  /** What they offer right now, by name. Empty until that is known. `words.definition` has these choices filled in. */
  offered: Readonly<Record<string, Offered>>
  /** Pictures that come with the plugin. */
  art: readonly { name: string; url: string }[]
}

export const EditorContext = createContext<Editor | undefined>(undefined)
export function useEditor(): Editor {
  const editor = useContext(EditorContext)
  if (!editor) throw new Error('This part belongs inside the form builder.')
  return editor
}
