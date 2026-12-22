import { createContext, useContext } from 'react'
import type { FormDefinition, FormImage, LocalizedText, QuestionTypes } from '../core/index.js'
import type { FormContext } from '../react/fields.js'
import type { Words } from './meta.js'
import type { Moved } from './ops.js'

/** What is open in the settings panel: the id of a question or page, or one of the two extra pages. */
export type Selection = string | 'welcome' | 'confirmation'

export interface Editor {
  definition: FormDefinition
  types: QuestionTypes
  words: Words
  context: FormContext
  fonts: Record<string, { label: string; stack: string }>
  selected: Selection
  select: (id: Selection) => void
  edit: (change: (definition: FormDefinition) => FormDefinition, tag?: string) => void
  /** Applies a move, or says why it can't be done. */
  move: (moved: Moved | undefined) => void
  notify: (message: string) => void
  /** The text of the language being edited, and the default language's as a hint. */
  read: (text: LocalizedText | undefined) => { value: string; hint: string }
  write: (text: LocalizedText | undefined, value: string) => LocalizedText
  /** Opens the site's media library. Missing when the site has none. */
  openLibrary?: (onPick: (image: FormImage) => void) => void
  /** Pictures that come with the plugin. */
  art: readonly { name: string; url: string }[]
}

export const EditorContext = createContext<Editor | undefined>(undefined)
export function useEditor(): Editor {
  const editor = useContext(EditorContext)
  if (!editor) throw new Error('This part belongs inside the form builder.')
  return editor
}
