import type { CSSProperties } from 'react'
import { isRecord } from '../core/util.js'
import { FormLoader, type FormLoaderProps } from '../react/FormLoader.js'
import type { FormToShow } from '../react/PayloadForm.js'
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
  /** In that list, when no published form fits. */
  none: string
  /** In that list, when it can't be loaded. Its search button tries again. */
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
  none: 'No published forms found.',
  loadFailed: 'The forms couldn’t be loaded. Search again to retry.',
  empty: 'Choose a form in the settings of this block.',
  unavailable: 'This form isn’t published, or it takes no responses right now. Visitors see a short message here.',
}

export interface FormBlockOptions extends Omit<FormLoaderProps, 'id' | 'loaded' | 'fullPage'> {
  /** The name of the block in the editor. */
  label?: string
  /** What the block says to editors, in another language. What you leave out is in English. */
  editorTexts?: Partial<FormBlockEditorTexts>
}
/** Pages saved before 0.1.2 have the title too. */
type Picked = { id: string | number; title?: string } | null | undefined
export interface FormBlockProps {
  form?: Picked
  /** The form itself. The server adds it before the page is rendered (see `puckForms`). It is never saved. */
  loaded?: FormToShow
}
/** Page data can hold anything, so only what looks like this very form is shown. If not, the browser loads it. */
const loadedForm = (loaded: unknown, id: string | number) => (isRecord(loaded) && String(loaded.id) === String(id) && isRecord(loaded.definition) && Array.isArray(loaded.definition.pages) ? loaded as unknown as FormToShow : undefined)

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
  /** How the last search went. Puck shows only one list at a time, and has no way of its own to say that it failed. */
  let list: 'loading' | 'loaded' | 'failed' = 'loading'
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
          list = 'loading'
          try {
            const response = await fetch(`${serverURL}${path}?${where}`, { credentials: 'include' })
            if (!response.ok) throw new Error(String(response.status))
            const { docs } = (await response.json()) as { docs: { id: string | number; title?: string }[] }
            if (!Array.isArray(docs)) throw new Error('No list of forms.')
            list = 'loaded'
            return docs
          } catch {
            // Puck would go on loading forever.
            list = 'failed'
            return []
          }
        },
        // It would keep the empty list of a search that failed, and not find a form that was published since.
        cache: { enabled: false },
        renderFooter: ({ items }: { items: unknown[] }) => <span role="status">{list === 'failed' ? texts.loadFailed : list === 'loaded' && !items.length ? texts.none : ''}</span>,
        mapRow: ({ title }: { title?: string }) => ({ [texts.form]: title || texts.untitled }),
        // Only which form it is. Everyone can read what a published page keeps, and the name of a form is only for the team.
        mapProp: ({ id }: { id: string | number }) => ({ id }),
        getItemSummary: (item: Picked) => (item?.id === undefined ? texts.form : <FormName key={item.id} id={item.id} url={`${serverURL}${path}`} unknown={texts.form} />),
      },
    },
    render: ({ form, loaded, puck }: FormBlockProps & { puck?: { isEditing?: boolean } }) => {
      const id = form && typeof form === 'object' ? form.id : undefined
      if (typeof id !== 'string' && typeof id !== 'number') return puck?.isEditing ? <div style={note}>{texts.empty}</div> : <></>
      const shown = <FormLoader {...options} id={id} loaded={loadedForm(loaded, id)} unavailable={options.unavailable ?? (puck?.isEditing ? <div style={note}>{texts.unavailable}</div> : undefined)} />
      // Clicks in the editor select the block instead of filling in the form.
      return puck?.isEditing ? <div inert>{shown}</div> : shown
    },
  }
}
