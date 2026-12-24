import type { Block, CollectionSlug } from 'payload'
import { relationship } from 'payload/shared'
import { de } from '../builder/languages/de.js'
import { es } from '../builder/languages/es.js'
import { fr } from '../builder/languages/fr.js'

export interface PayloadFormBlockOptions {
  /** The name of the block in the page data. Default: `form`. */
  slug?: string
  /** The collection with the forms, if you renamed it with `slugs`. Default: `forms`. */
  forms?: string
}

const label = (text: 'Form' | 'Forms') => ({ en: text, de: de.texts[text] as string, es: es.texts[text] as string, fr: fr.texts[text] as string })

/**
 * A block for Payload's `blocks` field and for rich text, with which editors choose a published form:
 *
 * ```ts
 * { name: 'layout', type: 'blocks', blocks: [formBlock()] }
 * BlocksFeature({ blocks: [formBlock()] })
 * ```
 *
 * On the site, show it with `<FormLoader id={block.form} />`.
 */
export function formBlock({ slug = 'form', forms = 'forms' }: PayloadFormBlockOptions = {}): Block {
  return {
    slug,
    labels: { singular: label('Form'), plural: label('Forms') },
    fields: [{
      name: 'form', label: label('Form'), type: 'relationship', relationTo: forms as CollectionSlug, required: true,
      // Always the id. The form itself also holds what is only for the team, and pages pass their blocks on to the browser.
      maxDepth: 0,
      filterOptions: { _status: { equals: 'published' } },
      // Only for choosing one. Otherwise nobody could save a page anymore once its form is unpublished.
      validate: (value: unknown, options: object) => relationship(value as never, { ...options, filterOptions: undefined } as never),
    }],
  }
}
