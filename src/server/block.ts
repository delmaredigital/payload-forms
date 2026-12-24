import type { Block, CollectionSlug } from 'payload'
import { de } from '../builder/languages/de.js'
import { es } from '../builder/languages/es.js'
import { fr } from '../builder/languages/fr.js'

export interface PayloadFormBlockOptions {
  /** The name of the block in the page data. Default: `form`. */
  slug?: string
  /** The collection with the forms, if you renamed it with `slugs`. Default: `forms`. */
  forms?: string
}

const label = (text: 'Form' | 'Forms' | 'Until it’s published, visitors can’t fill it in.') => ({ en: text, de: de.texts[text] as string, es: es.texts[text] as string, fr: fr.texts[text] as string })

/**
 * A block for Payload's `blocks` field and for rich text, with which editors choose a form:
 *
 * ```ts
 * { name: 'layout', type: 'blocks', blocks: [formBlock()] }
 * BlocksFeature({ blocks: [formBlock()] })
 * ```
 *
 * On the site, show it with `<FormBlock form={block.form} />`.
 */
export function formBlock({ slug = 'form', forms = 'forms' }: PayloadFormBlockOptions = {}): Block {
  return {
    slug,
    // `EmbeddedForm`. Payload would name it after the slug, but `Form` is already the collection's, and one name twice breaks all of GraphQL.
    interfaceName: `Embedded${slug.replace(/(?:^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, first: string) => first.toUpperCase())}`,
    labels: { singular: label('Form'), plural: label('Forms') },
    fields: [{
      name: 'form', label: label('Form'), type: 'relationship', relationTo: forms as CollectionSlug, required: true,
      // Always the id. The form itself also holds what is only for the team, and pages pass their blocks on to the browser.
      maxDepth: 0,
      admin: {
        description: label('Until it’s published, visitors can’t fill it in.'),
        // With a condition, Payload lets the database store nothing here. Otherwise nobody could delete a form that a page still uses.
        condition: () => true,
      },
    }],
  }
}
