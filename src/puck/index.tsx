import type { CSSProperties } from 'react'
import { FormLoader, type FormLoaderProps } from '../react/FormLoader.js'
import { FormName } from './FormName.js'

export { FormsProvider } from '../react/FormLoader.js'

export interface FormBlockOptions extends Omit<FormLoaderProps, 'id' | 'fullPage'> {
  /** The name of the block in the editor. */
  label?: string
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
 */
export function createFormBlock({ label = 'Form', ...options }: FormBlockOptions = {}) {
  const { serverURL = '', path = '/api/forms' } = options
  return {
    label,
    defaultProps: { form: null } as FormBlockProps,
    fields: {
      form: {
        type: 'external' as const,
        label: 'Form',
        placeholder: 'Choose a form',
        showSearch: true,
        fetchList: async ({ query }: { query?: string } = {}) => {
          const where = new URLSearchParams({ depth: '0', limit: '50', sort: 'title', 'where[and][0][_status][equals]': 'published' })
          if (query?.trim()) where.set('where[and][1][title][like]', query.trim())
          const response = await fetch(`${serverURL}${path}?${where}`, { credentials: 'include' })
          if (!response.ok) throw new Error('The forms couldn’t be loaded.')
          return ((await response.json()) as { docs: { id: string | number; title?: string }[] }).docs
        },
        mapRow: ({ title }: { title?: string }) => ({ Form: title || 'Untitled form' }),
        // Only which form it is. Everyone can read what a published page keeps, and the name of a form is only for the team.
        mapProp: ({ id }: { id: string | number }) => ({ id }),
        getItemSummary: (item: Picked) => (item?.id === undefined ? 'Form' : <FormName key={item.id} id={item.id} url={`${serverURL}${path}`} />),
      },
    },
    render: ({ form, puck }: FormBlockProps & { puck?: { isEditing?: boolean } }) => {
      const id = form && typeof form === 'object' ? form.id : undefined
      if (typeof id !== 'string' && typeof id !== 'number') return puck?.isEditing ? <div style={note}>Choose a form in the settings of this block.</div> : <></>
      const shown = <FormLoader {...options} id={id} unavailable={options.unavailable ?? (puck?.isEditing ? <div style={note}>This form isn’t published, or it takes no responses right now. Visitors see a short message here.</div> : undefined)} />
      // Clicks in the editor select the block instead of filling in the form.
      return puck?.isEditing ? <div inert>{shown}</div> : shown
    },
  }
}
