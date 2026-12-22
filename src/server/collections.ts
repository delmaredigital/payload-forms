import { APIError, type Access, type CollectionConfig, type PayloadRequest } from 'payload'
import { validateDefinition } from '../core/index.js'
import { isRecord, stableStringify } from '../core/util.js'
import { createEndpoints } from './endpoints.js'
import { latestVersion } from './live.js'
import type { FormsContext } from './options.js'

/** Sites often have customer logins too, so being signed in is not enough. */
const isAdminUser: Access = ({ req }) => Boolean(req.user) && req.user?.collection === req.payload.config.admin.user
const nobody: Access = () => false

export function createCollections(context: FormsContext): CollectionConfig[] {
  const { options, slugs, types } = context
  const manage = options.access?.manage ?? isAdminUser
  const group = 'Forms'

  const forms: CollectionConfig = {
    slug: slugs.forms,
    labels: { singular: 'Form', plural: 'Forms' },
    admin: { group, useAsTitle: 'title', defaultColumns: ['title', '_status', 'updatedAt'] },
    access: { create: manage, read: manage, readVersions: manage, update: manage, delete: manage },
    versions: { drafts: true },
    fields: [
      { name: 'title', type: 'text', required: true, admin: { description: 'For your team. Visitors don’t see it.' } },
      {
        name: 'definition', type: 'json', required: true,
        // Payload skips this for drafts, so a half-built form can be saved but not published.
        validate: (value: unknown) => {
          const issues = validateDefinition(value, types)
          if (!issues.length) return true
          const more = issues.length > 5 ? ` And ${issues.length - 5} more.` : ''
          return issues.slice(0, 5).map(({ message }) => message).join(' ') + more
        },
      },
      {
        name: 'acceptingResponses', type: 'checkbox', defaultValue: true,
        admin: { position: 'sidebar', description: 'Publish the form for a change here to take effect.' },
      },
      { name: 'closesAt', type: 'date', admin: { position: 'sidebar', date: { pickerAppearance: 'dayAndTime' } } },
    ],
    endpoints: createEndpoints(context),
    hooks: {
      afterChange: [
        async ({ doc, req }) => {
          if (doc._status === 'published') await saveVersion(context, req, doc)
          return doc
        },
      ],
      beforeDelete: [
        async ({ id, req }) => {
          // Payload has already checked that this user may delete the form. Its
          // versions and responses are looked at with full access on purpose:
          // skipping one the user can't see would leave it without a form.
          const { totalDocs } = await req.payload.count({
            collection: slugs.responses, where: { form: { equals: id } }, req, overrideAccess: true,
          })
          if (totalDocs) {
            throw new APIError(`This form has ${totalDocs} ${totalDocs === 1 ? 'response' : 'responses'}. Delete them first, or stop accepting responses instead.`, 409, null, true)
          }
          await req.payload.delete({ collection: slugs.versions, where: { form: { equals: id } }, req, overrideAccess: true })
        },
      ],
    },
  }

  const versions: CollectionConfig = {
    slug: slugs.versions,
    labels: { singular: 'Form version', plural: 'Form versions' },
    admin: { group, hidden: true, useAsTitle: 'number' },
    // Written only when a form is published, and never changed afterwards.
    access: { create: nobody, read: manage, update: nobody, delete: nobody },
    versions: false,
    fields: [
      { name: 'form', type: 'relationship', relationTo: slugs.forms, required: true, index: true },
      { name: 'number', type: 'number', required: true },
      { name: 'definition', type: 'json', required: true },
    ],
    indexes: [{ fields: ['form', 'number'], unique: true }],
  }

  const responses: CollectionConfig = {
    slug: slugs.responses,
    labels: { singular: 'Response', plural: 'Responses' },
    admin: { group, defaultColumns: ['id', 'form', 'createdAt'] },
    // Created only by the submit endpoint, which checks the answers first.
    access: { create: nobody, read: manage, update: nobody, delete: manage },
    versions: false,
    fields: [
      { name: 'form', type: 'relationship', relationTo: slugs.forms, required: true, index: true },
      { name: 'version', type: 'relationship', relationTo: slugs.versions, required: true },
      { name: 'answers', type: 'json', required: true },
      { name: 'locale', type: 'text' },
      // Chosen by the browser for each attempt, so sending twice stores one response.
      { name: 'key', type: 'text', required: true, admin: { hidden: true } },
    ],
    indexes: [{ fields: ['form', 'key'], unique: true }],
  }

  const all = { forms, versions, responses }
  return (Object.keys(all) as (keyof typeof all)[]).map((name) => options.overrides?.[name]?.(all[name]) ?? all[name])
}

/**
 * Keeps a permanent copy of what was published, unless nothing changed. It runs
 * after the form itself is saved, in the same transaction where the database
 * has them. Without one (SQLite by default), a failure here leaves the previous
 * version live, and publishing again repairs it.
 */
async function saveVersion(context: FormsContext, req: PayloadRequest, form: { id: number | string; definition: unknown }) {
  const { slugs } = context
  if (!isRecord(form.definition)) return
  const latest = await latestVersion(context, req.payload, form.id, req)
  if (latest && stableStringify(latest.definition) === stableStringify(form.definition)) return
  await req.payload.create({
    collection: slugs.versions,
    data: { form: form.id, number: (latest?.number ?? 0) + 1, definition: form.definition },
    req,
    // Nobody may write versions directly. The user was allowed to publish the form.
    overrideAccess: true,
  })
}
