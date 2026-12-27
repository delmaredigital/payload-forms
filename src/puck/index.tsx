import type { CSSProperties } from 'react'
import { FormLoader, type FormLoaderProps } from '../react/FormLoader.js'
import { FormName } from './FormName.js'

export { FormsProvider } from '../react/FormLoader.js'

/** What the block itself says to editors. Visitors see none of it. */
export interface FormBlockEditorTexts {
  /** Names the field and the column in the list of forms, and stands for a form whose name can't be read. */
  form: string
  /** On the button that opens the list of forms. */
  choose: string
  /** A form without a name, in that list. */
  untitled: string
  /** The error when the list can't be loaded. */
  loadFailed: string
  /** On the page, as long as no form is chosen. */
  empty: string
  /** On the page, in place of a form that visitors can't fill in. `unavailable` counts more. */
  unavailable: string
}
const english: FormBlockEditorTexts = {
  form: 'Form',
  choose: 'Choose a form',
  untitled: 'Untitled form',
  loadFailed: 'The forms couldn’t be loaded.',
  empty: 'Choose a form in the settings of this block.',
  unavailable: 'This form isn’t published, or it takes no responses right now. Visitors see a short message here.',
}

export interface FormBlockOptions extends Omit<FormLoaderProps, 'id' | 'fullPage'> {
  /** The name of the block in the editor. */
  label?: string
  /** What the block says to editors, in another language. What you leave out is in English. */
  editorTexts?: Partial<FormBlockEditorTexts>
}
/** Pages saved before 0.1.2 have the title too. */
type Picked = { id: string | number; title?: string } | null | undefined
export interface FormBlockProps { form?: Picked }

const note: CSSProperties = { padding: 32, border: '1px dashed currentColor', borderRadius: 6, textAlign: 'center' }

/**
 * A Puck block that shows a published form. Add it to the config of your
 * editor and to the one that renders pages:
 *
 * ```ts
 * components: { Form: createFormBlock() }
 * ```
 *
 * Pages keep only which form it is, so a change to the form shows everywhere.
 *
 * The editor is in the admin panel, outside the `FormsProvider` of your site.
 * For a form in another language there, pass `locale` and `languages` here.
 */
export function createFormBlock({ label = 'Form', editorTexts, ...options }: FormBlockOptions = {}) {
  const texts = { ...english, ...editorTexts }
  const { serverURL = '', path = '/api/forms' } = options
  return {
    label,
    defaultProps: { form: null } as FormBlockProps,
    fields: {
      form: {
        type: 'external' as const,
        label: texts.form,
        placeholder: texts.choose,
        showSearch: true,
        fetchList: async ({ query }: { query?: string } = {}) => {
          const where = new URLSearchParams({ depth: '0', limit: '50', sort: 'title', 'where[and][0][_status][equals]': 'published' })
          if (query?.trim()) where.set('where[and][1][title][like]', query.trim())
          const response = await fetch(`${serverURL}${path}?${where}`, { credentials: 'include' })
          if (!response.ok) throw new Error(texts.loadFailed)
          return ((await response.json()) as { docs: { id: string | number; title?: string }[] }).docs
        },
        mapRow: ({ title }: { title?: string }) => ({ [texts.form]: title || texts.untitled }),
        // Only which form it is. Everyone can read what a published page keeps, and the name of a form is only for the team.
        mapProp: ({ id }: { id: string | number }) => ({ id }),
        getItemSummary: (item: Picked) => (item?.id === undefined ? texts.form : <FormName key={item.id} id={item.id} url={`${serverURL}${path}`} unknown={texts.form} />),
      },
    },
    render: ({ form, puck }: FormBlockProps & { puck?: { isEditing?: boolean } }) => {
      const id = form && typeof form === 'object' ? form.id : undefined
      if (typeof id !== 'string' && typeof id !== 'number') return puck?.isEditing ? <div style={note}>{texts.empty}</div> : <></>
      const shown = <FormLoader {...options} id={id} unavailable={options.unavailable ?? (puck?.isEditing ? <div style={note}>{texts.unavailable}</div> : undefined)} />
      // Clicks in the editor select the block instead of filling in the form.
      return puck?.isEditing ? <div inert>{shown}</div> : shown
    },
  }
}
