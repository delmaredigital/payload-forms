import { APIError, type Access, type CollectionConfig, type PayloadRequest } from 'payload'
import { validateDefinition } from '../core/index.js'
import { isRecord, stableStringify } from '../core/util.js'
import { createEndpoints } from './endpoints.js'
import { latestVersion } from './live.js'
import type { BuilderSettings, FormsContext } from './options.js'

/** Sites often have customer logins too, so being signed in is not enough. */
const isAdminUser: Access = ({ req }) => Boolean(req.user) && req.user?.collection === req.payload.config.admin.user
const nobody: Access = () => false

export function createCollections(context: FormsContext): CollectionConfig[] {
  const { options, slugs, types } = context
  const manage = options.access?.manage ?? isAdminUser
  const group = 'Forms'
  const { builder } = options
  const media = options.media === undefined ? undefined : [options.media].flat()

  const forms: CollectionConfig = {
    slug: slugs.forms,
    labels: { singular: 'Form', plural: 'Forms' },
    admin: {
      group, useAsTitle: 'title', defaultColumns: ['title', '_status', 'updatedAt'],
      ...(builder !== false && {
        components: { views: { edit: {
          default: { Component: builder ?? '@delmaredigital/payload-forms/admin#FormBuilder' },
          // Payload's own fields, for fields a site added and for looking at the JSON.
          details: { Component: '@delmaredigital/payload-forms/admin#FormDetails', path: '/details', tab: { label: 'Details', href: '/details', order: 50, condition: () => Boolean(options.overrides?.forms) } },
        } } },
        custom: { payloadForms: { formURL: options.formURL, media, responses: slugs.responses } satisfies BuilderSettings },
      }),
    },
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
      { name: 'template', type: 'checkbox', index: true, admin: { position: 'sidebar', description: 'Offer this form as a starting point for new ones.' } },
      // Marks versions the builder saved by itself, so that they can be thinned out.
      { name: 'autosaved', type: 'checkbox', hidden: true, admin: { disableBulkEdit: true, disableListColumn: true, disableListFilter: true } },
    ],
    endpoints: createEndpoints(context),
    hooks: {
      beforeChange: [
        ({ data, originalDoc, operation, req }) => {
          // The builder says which version it started from, so two people can't undo each other's work unseen.
          const seen = req.query?.seen
          if (operation === 'update' && typeof seen === 'string' && originalDoc?.updatedAt && Date.parse(seen) !== Date.parse(originalDoc.updatedAt as string)) {
            throw new APIError('Someone else changed this form in the meantime.', 409, null, true)
          }
          return { ...data, autosaved: savedByBuilder(req) && data._status !== 'published' }
        },
      ],
      afterChange: [
        async ({ doc, req }) => {
          if (doc._status === 'published') await saveVersion(context, req, doc)
          else if (savedByBuilder(req)) await thinVersions(slugs.forms, req, doc.id)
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

const savedByBuilder = (req: PayloadRequest) => req.query?.builder === 'true'
const CHECKPOINT = 10 * 60_000

/**
 * The builder saves while someone types. Without this, a few minutes of work
 * would push every useful version out of the history. Payload's own autosave
 * can't be used: it also creates an empty form whenever someone opens "new".
 *
 * A save replaces the one before it while both are within ten minutes of the
 * version before those. What is left is a checkpoint about every ten minutes,
 * including what the form was like before a break.
 */
async function thinVersions(slug: string, req: PayloadRequest, id: number | string) {
  // The user was just allowed to save this form, and only versions the builder made are removed.
  const { docs } = await req.payload.findVersions({ collection: slug as never, where: { parent: { equals: id } }, sort: '-createdAt', limit: 3, depth: 0, req, overrideAccess: true, showHiddenFields: true })
  const [newest, previous, before] = docs as unknown as { id: number | string; createdAt: string; version: { autosaved?: boolean; _status?: string } }[]
  if (!previous?.version.autosaved || previous.version._status !== 'draft') return
  if (!before || Date.parse(newest!.createdAt) - Date.parse(before.createdAt) >= CHECKPOINT) return
  await req.payload.db.deleteVersions({ collection: slug as never, where: { id: { equals: previous.id } }, req })
}
