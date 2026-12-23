import * as ui from '@payloadcms/ui'
import { oneOf } from '../core/oneOf.js'

/** The title of the form that is open, and a way to change it in the header. Payload 4 has a hook of its own for it. */
export const useTitle = oneOf<() => { title?: string; setDocumentTitle: (title: string) => void }>(ui, 'useDocumentTitle', 'useDocumentInfo')!
