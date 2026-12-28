import { APIError, type Access, type CollectionAfterDeleteHook, type CollectionBeforeChangeHook, type CollectionBeforeDeleteHook, type CollectionConfig, type CollectionSlug, type Field, type Payload, type PayloadRequest, type Where, isolateObjectProperty } from 'payload'
import { checkExtensions, checkStages, linksToPayment, outdated, readStages, validateDefinition, validateFollowUps, VERSIONS, type FormDefinition } from '../core/index.js'
import { isRecord, stableStringify } from '../core/util.js'
import { countsCollection, deleteCounts } from './counts.js'
import { encryptionHooks } from './encrypt.js'
import { idField } from './ids.js'
import { addedFields, exactRules, formMatches, isAdminUser, likeForm, maySee, readHistory } from './access.js'
import { createEndpoints, createResponseEndpoints } from './endpoints.js'
import { planAutomatic } from './extensions.js'
import { fileCollection } from './files.js'
import { hideRestricted, keepRestricted, noFilters, readFiles, restrictedFields, restrictedIn } from './restricted.js'
import { upgradeDefinition, upgradeHooks, upgradeSettings } from './versions.js'
import { latestVersion, toIdOf, type VersionDoc } from './live.js'
import { keepInReach, keepResponses, noteRestore, refuseShorter } from './moves.js'
import { claim, lockCollection, release } from './locks.js'
import { NEEDS_COPY } from '../core/places.js'
import { clearDeletion, finishDeletions, noteDeletion } from './deletions.js'
import { inTransaction, isConflict, sayConflict } from './mongo.js'
import { formPage, keepWhilePaying, paymentFields, readyFor, sayNotReady, stopInTrash } from './payments.js'
import { deleteRegister, givePlacesBack, joinRegister, placesCollection } from './places.js'
import { missingPrice, sharedHome } from './sources.js'
import { safeMessage } from './log.js'
import { ACCEPTED, lookAgain } from './responses.js'
import { onlyChanges, serverOnly } from './updates.js'
import type { BuilderSettings, FormsContext } from './options.js'
import { ask, inEveryLanguage, notIn, withoutAuthors } from './payloads.js'
import { saveAgain } from './again.js'

const nobody: Access = () => false

export function createCollections(context: FormsContext): CollectionConfig[] {
  const { options, slugs, types, labels: { label, tab } } = context
  const manage = options.access?.manage ?? isAdminUser
  // `insights.ts` recognizes the one for reading by what it says.
  const accepted = (access: Access): Access => async (args) => {
    const allowed = await access(args)
    if (!allowed) return false
    return { and: [...(typeof allowed === 'object' ? [allowed] : []), ACCEPTED] }
  }
  const [read, update, remove] = [likeForm(context, 'read'), likeForm(context, 'update'), likeForm(context, 'delete')]
  const group = label('Forms')
  const { builder, extensions = [] } = options
  const encrypt = options.responses?.encrypt
  const actions = (options.followUps?.actions ?? []).map(({ name, label, description, inputs, hidden }) => ({ name, label, description, inputs, ...(hidden && { hidden }) }))
  const media = options.media === undefined ? undefined : [options.media].flat()

  const custom = { payloadForms: { formURL: options.formURL, media, slugs, users: context.users, actions, encrypted: Boolean(encrypt), uploads: Boolean(options.uploads), payments: Boolean(options.payments), restricted: Boolean(options.access?.readRestricted), drafts: Boolean(options.drafts), ...(options.choiceSources?.length && { sources: options.choiceSources.map(({ name, label = name }) => ({ name, label })) }), extensions: extensions.map(({ name, version = 1, admin }) => ({ name, version, ...(admin && { admin: true }) })) } satisfies BuilderSettings }

  const encryption = encrypt ? encryptionHooks(encrypt) : undefined
  const upgrades = (upgrade: typeof upgradeDefinition) => (extensions.length ? { hooks: upgradeHooks(extensions, upgrade) } : {})
  const readUpgrades = (upgrade: typeof upgradeDefinition) => (extensions.length ? { hooks: { afterRead: upgradeHooks(extensions, upgrade, context).afterRead } } : {})
  const otherVersion = (names: string[]) => `What ${names.map((name) => `“${name}”`).join(', ')} keeps on this form is from another version of it, and can’t be used here. Ask your developer.`

  const forms: CollectionConfig = {
    slug: slugs.forms,
    labels: { singular: label('Form'), plural: label('Forms') },
    admin: {
      group, useAsTitle: 'title', defaultColumns: ['title', '_status', 'updatedAt'],
      ...(builder !== false && {
        components: { views: { edit: {
          default: { Component: builder ?? '@delmaredigital/payload-forms/admin#FormBuilder' },
          responses: { Component: '@delmaredigital/payload-forms/admin#FormResponses', path: '/responses', tab: { label: tab('Responses'), href: '/responses', order: 150 } },
          ...(options.insights !== false && { insights: { Component: '@delmaredigital/payload-forms/admin#FormInsights', path: '/insights', tab: { label: tab('Insights'), href: '/insights', order: 160 } } }),
          // Payload's own fields, for fields a site added and for looking at the JSON.
          details: { Component: '@delmaredigital/payload-forms/admin#FormDetails', path: '/details', tab: { label: tab('Details'), href: '/details', order: 50, condition: ({ collectionConfig }) => Boolean(options.overrides?.forms) || addedFields(collectionConfig, context.fields.get(slugs.forms)).length > 0 } },
        } } },
        custom,
      }),
    },
    access: { create: manage, read: manage, readVersions: readHistory(context), update: manage, delete: manage },
    // No limit from Payload: it would remove what people saved themselves. `thinVersions` tidies up what the builder saved.
    versions: { drafts: true, maxPerDoc: 0 },
    fields: [
      { name: 'title', label: label('Title'), type: 'text', required: true, admin: { description: label('For your team. Visitors don’t see it.') } },
      {
        name: 'definition', label: label('Definition'), type: 'json', required: true, ...upgrades(upgradeDefinition),
        // Payload skips this for drafts, so a half-built form can be saved but not published.
        validate: async (value: unknown, { data, id, req }: { data: Partial<Record<string, unknown>>; id?: number | string; req: PayloadRequest }) => {
          // First, because old settings can look wrong in many ways.
          const old = outdated(extensions, value, undefined)
          if (old.length) return otherVersion(old)
          const issues = validateDefinition(value, types)
          if (!issues.length) {
            // Nobody could see the answers, and the editor would find out too late.
            if (!options.access?.readRestricted && restrictedIn(value as FormDefinition).length) return 'This site doesn’t say who may see restricted answers. Ask your developer to set `access.readRestricted`.'
            // Whoever closes a form must not be stopped because it can't take payments. Payload also checks when someone unpublishes.
            const closed = data?._status === 'draft' || data?.acceptingResponses === false || Boolean(data?.closesAt && Date.parse(String(data.closesAt)) <= Date.now())
            if (closed) return true
            const form = { id: id ?? '', title: String(data?.title ?? ''), doc: { ...data, ...(id !== undefined && { id }) } }
            const free = await missingPrice(context, req.payload, form, value as FormDefinition)
            if (free) return free
            if (!(value as FormDefinition).payment) return true
            const ready = await readyFor(context, req.payload, form, { fresh: true })
            return typeof ready === 'string' ? sayNotReady(ready) : true
          }
          const more = issues.length > 5 ? ` And ${issues.length - 5} more.` : ''
          return issues.slice(0, 5).map(({ message }) => message).join(' ') + more
        },
      },
      {
        name: 'acceptingResponses', label: label('Accepting Responses'), type: 'checkbox', defaultValue: true,
        admin: { position: 'sidebar', description: label('Publish the form for a change here to take effect.') },
      },
      { name: 'closesAt', label: label('Closes At'), type: 'date', admin: { position: 'sidebar', date: { pickerAppearance: 'dayAndTime' } } },
      { name: 'template', label: label('Template'), type: 'checkbox', index: true, admin: { position: 'sidebar', description: label('Offer this form as a starting point for new ones.') } },
      {
        // Not part of the definition, because visitors can read that.
        name: 'followUps', label: label('Follow Ups'), type: 'json', admin: { hidden: builder !== false },
        validate: (value: unknown, { siblingData, req }: { siblingData: Partial<Record<string, unknown>>; req: PayloadRequest }) => {
          const { definition } = siblingData
          // The form's own problems come first. They can make a follow-up look broken.
          if (validateDefinition(definition, types).length) return true
          return validateFollowUps(value, definition as FormDefinition, types, actions.filter(({ hidden }) => !hidden)).slice(0, 5).map(({ message }) => message).join(' ')
            || (linksToPayment(value) && !formPage(context, req.payload, 'id') ? 'An email of this form has a link to pay, but this site doesn’t say where its forms are. Ask your developer to set `formURL` and `serverURL`.' : true)
        },
      },
      {
        // What extensions keep on the form, by their names. As private as the follow-ups.
        name: 'extensions', label: label('Extensions'), type: 'json', admin: { hidden: builder !== false }, ...upgrades(upgradeSettings),
        validate: (value: unknown, { siblingData }: { siblingData: Partial<Record<string, unknown>> }) => {
          const definition = siblingData.definition as FormDefinition
          if (value !== undefined && value !== null && !isRecord(value)) return 'The settings of the extensions are not valid.'
          if (validateDefinition(definition, types).length) return true
          const old = outdated(extensions, undefined, value)
          if (old.length) return otherVersion(old)
          const problems = checkExtensions(extensions, value, definition, types).map(({ message }) => message)
          if (!problems.length) problems.push(...planAutomatic(options, { definition, extensions: value }, types, actions).problems)
          return problems.slice(0, 5).join(' ') || true
        },
      },
      {
        // For the team. The inbox goes by what is published, like everything else about the form.
        name: 'stages', label: label('Stages'), type: 'json', admin: { hidden: builder !== false }, validate: (value: unknown) => checkStages(value) ?? true,
      },
      { name: 'keepDays', label: label('Keep Days'), type: 'number', min: 1, max: 3650, admin: { position: 'sidebar', description: label('Delete responses after this many days. Leave empty to keep them.') } },
      // Marks versions the builder saved by itself, so that they can be thinned out.
      { name: 'autosaved', type: 'checkbox', hidden: true, admin: notIn('bulkEdit', 'column', 'filter') },
    ],
    endpoints: createEndpoints(context),
    hooks: {
      beforeOperation: [noteRestore, inEveryLanguage],
      beforeChange: [
        keepInReach(context),
        keepRestricted(context),
        keepResponses(context),
        async ({ data, originalDoc, operation, req }) => {
          // The builder says which version it started from, so two people can't undo each other's work unseen.
          const seen = req.query?.seen
          if (operation === 'update' && typeof seen === 'string' && originalDoc?.updatedAt && Date.parse(seen) !== Date.parse(originalDoc.updatedAt as string)) {
            throw changedMeanwhile()
          }
          if (operation === 'update' && typeof seen === 'string' && originalDoc) {
            // Two saves can start from the same version at the same moment. Only one may replace it.
            const key = `save:${originalDoc.id}:${Date.parse(seen)}`
            if (!(await claim(req.payload, slugs.locks, key, req))) throw changedMeanwhile()
            req.context.payloadFormsLock = key
          }
          // JSON has nothing undefined, and MongoDB would make it null. That is not the same to an extension.
          for (const field of ['definition', 'followUps', 'extensions']) if (data[field]) data[field] = JSON.parse(JSON.stringify(data[field]))
          return { ...data, autosaved: savedByBuilder(req) && data._status !== 'published' }
        },
      ],
      afterChange: [
        async ({ data, doc, operation, overrideAccess, req }) => {
          // Payload can't check a query before something exists. Nobody may make a form for a team that isn't theirs, or
          // one in the builder that is gone right away because it belongs to none.
          if (operation === 'create' && !overrideAccess) {
            const { access } = req.payload.collections[slugs.forms]!.config
            // Whoever may only create forms can. Any query there is counts.
            const queries = [await ask(manage, slugs.forms, { req }), await ask(access.create, slugs.forms, { req, data: doc }), await ask(access.update, slugs.forms, { req, id: doc.id })].filter((allowed) => typeof allowed === 'object')
            const mine = (!queries.length || await formMatches(context, req, doc.id, { and: queries }))
              && (req.query?.start !== 'true' || await req.payload.findByID({ collection: slugs.forms, id: doc.id, draft: true, depth: 0, disableErrors: true, req, overrideAccess: false }))
            if (!mine) {
              // For databases without transactions. The user made it a moment ago.
              await req.payload.delete({ collection: slugs.forms, id: doc.id, depth: 0, req, overrideAccess: true })
              throw new APIError('You wouldn’t be able to open this form. If several teams share this site, choose yours in the menu, then try again.', 400, null, true)
            }
          }
          // The caller may have asked for only some fields.
          if ((doc._status ?? data._status ?? 'published') === 'published') {
            await saveVersion(context, req, doc.id, !overrideAccess)
            if (operation === 'update') await restage(context, req, doc.id)
          }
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
            collection: slugs.responses, where: { form: { equals: id } }, trash: true, req, overrideAccess: true,
          })
          if (totalDocs) {
            throw new APIError('This form has responses. Delete them first, or stop accepting responses instead.', 409, null, true)
          }
        },
        remember(context, slugs.versions, 'form'),
        ...(options.uploads ? [remember(context, slugs.files, 'form')] : []),
      ],
      afterDelete: [forget(context), ({ id, req }) => deleteRegister(context, req.payload, id, req), ({ id, req }) => deleteCounts(context, req.payload, id, req)],
      afterError: [
        async ({ req }) => {
          // A save that failed must not stand in the way of the next one. With transactions the lock is gone already.
          const key = req.context.payloadFormsLock
          if (typeof key === 'string') await release(req.payload, slugs.locks, { key }).catch(() => { /* Tidied up later. */ })
        },
      ],
    },
  }

  const versions: CollectionConfig = {
    slug: slugs.versions,
    // Payload calls its own history of a form FormVersion, and GraphQL can't start with two types of one name.
    graphQL: { singularName: 'PublishedForm', pluralName: 'PublishedForms' },
    labels: { singular: 'Form version', plural: 'Form versions' },
    admin: { group, hidden: true, useAsTitle: 'number' },
    // Written only when a form is published, and never changed afterwards.
    access: { create: nobody, read, update: nobody, delete: nobody },
    versions: false,
    ...withoutAuthors,
    fields: [
      // Not required, here and below, so that the database can delete the form first: see `remember`.
      { name: 'form', type: 'relationship', relationTo: slugs.forms, index: true },
      { name: 'number', type: 'number', required: true },
      { name: 'definition', type: 'json', required: true, ...readUpgrades(upgradeDefinition) },
      // Published with the form, and private. Later drafts don't change what happens to responses.
      { name: 'followUps', type: 'json' },
      { name: 'extensions', type: 'json', ...readUpgrades(upgradeSettings) },
      { name: 'automatic', type: 'json' },
      { name: 'keepDays', type: 'number', index: true },
    ],
    indexes: [{ fields: ['form', 'number'], unique: true }],
  }

  // What a visitor sent stays as it was sent.
  const sent = { access: { update: () => false } }
  const [status, stage] = onlyChanges<Field>(
    {
      name: 'status', label: label('Status'), type: 'select', required: true, defaultValue: 'new', index: true, options: [{ value: 'new', label: label('New') }, { value: 'open', label: label('In progress') }, { value: 'done', label: label('Done') }],
      admin: { position: 'sidebar' },
    },
    // One of the form's own stages. It decides the status: see `keepStage`.
    { name: 'stage', type: 'text', index: true, admin: { hidden: true } },
  ) as [Field, Field]
  const responses: CollectionConfig = {
    slug: slugs.responses,
    labels: { singular: label('Response'), plural: label('Responses') },
    admin: {
      group, defaultColumns: encrypt ? ['id', 'form', 'status', 'createdAt'] : ['summary', 'form', 'status', 'createdAt'], ...(!encrypt && { useAsTitle: 'summary', listSearchableFields: ['search'] }),
      ...(builder !== false && { custom }),
    },
    // Created only by the submit endpoint, which checks the answers first. The team can change the status and the note.
    access: { create: nobody, read: accepted(read), update: accepted(update), delete: accepted(remove) },
    versions: false,
    ...withoutAuthors,
    fields: [
      idField,
      { name: 'form', label: label('Form'), type: 'relationship', relationTo: slugs.forms, required: true, index: true, ...sent, admin: { readOnly: true, position: 'sidebar' } },
      { name: 'version', type: 'relationship', relationTo: slugs.versions, required: true, ...sent, admin: { hidden: true } },
      {
        name: 'answers', label: label('Answers'), type: 'json', required: true, access: { ...sent.access, read: noFilters },
        hooks: { beforeChange: encryption?.beforeChange, afterRead: [...(encryption?.afterRead ?? []), hideRestricted(context)] },
        admin: { readOnly: true, ...notIn('column', 'filter'), ...(builder !== false && { components: { Field: '@delmaredigital/payload-forms/admin#AnswersField' } }) },
      },
      {
        // What was picked from a collection, as it was then, and the document it stands for. By question id like the answers, and as private as they are.
        name: 'chosen', type: 'json', access: { ...sent.access, read: noFilters },
        hooks: { beforeChange: encryption?.beforeChange, afterRead: [...(encryption?.afterRead ?? []), hideRestricted(context)] },
        admin: { hidden: true, ...notIn('column', 'filter') },
      },
      ...restrictedFields(context),
      status, stage,
      // Two people can change different things about a response at the same moment.
      ...onlyChanges<Field>({ name: 'assignee', label: label('Assigned to'), type: 'relationship', relationTo: context.users, index: true, admin: { position: 'sidebar' } }),
      ...onlyChanges<Field>({ name: 'note', label: label('Note'), type: 'textarea', admin: { position: 'sidebar', description: label('For your team. The visitor never sees it.') } }),
      { name: 'locale', label: label('Locale'), type: 'text', ...sent, admin: { readOnly: true, position: 'sidebar', condition: (data) => Boolean(data?.locale) } },
      // The first answers and all of them as text, for lists and search. Left empty when answers are encrypted.
      { name: 'summary', label: label('Summary'), type: 'text', ...sent, admin: { hidden: true } },
      { name: 'search', label: label('Answers'), type: 'textarea', ...sent, admin: { hidden: true, ...notIn('column', 'filter') } },
      // Chosen by the browser for each attempt, so sending twice stores one response.
      { name: 'key', type: 'text', required: true, ...sent, admin: { hidden: true } },
      // Tells a repeated request from another one with the same key. See `digestOf`.
      { name: 'digest', type: 'text', hidden: true, ...sent },
      // Where it is on its way to being complete, and what is left to do. Both empty once it is. See `StartedResponse`.
      serverOnly({ name: 'state', type: 'text', hidden: true, index: true, ...sent }),
      serverOnly({ name: 'todo', type: 'json', hidden: true, ...sent }),
      serverOnly({ name: 'turn', type: 'text', hidden: true, ...sent }),
      // For forms that can be full. Changed by its own route, which knows whether there is a place. See `places.ts`.
      serverOnly({
        name: 'booking', label: label('Place'), type: 'select', index: true, ...sent, admin: { readOnly: true, position: 'sidebar', condition: (data) => Boolean(data?.booking) },
        options: [{ value: 'confirmed', label: label('Has a place') }, { value: 'waiting', label: label('On the waiting list') }, { value: 'canceled', label: label('Canceled') }],
      }),
      // The places that its choices from a collection take. As private as the answers. See `places.ts`.
      serverOnly({ name: 'takes', type: 'json', hidden: true, ...sent, ...(options.responses?.encrypt && { hooks: encryptionHooks(options.responses.encrypt) }) }),
      // The follow-ups for someone who waits, for when they get a place.
      serverOnly({ name: 'later', type: 'json', hidden: true, ...sent }),
      ...(options.payments ? paymentFields(context, sent).map(serverOnly) : []),
    ],
    indexes: [{ fields: ['form', 'key'], unique: true }, { fields: ['form', 'createdAt'] }],
    endpoints: [...createResponseEndpoints(context), ...saveAgain(slugs.responses)],
    hooks: {
      beforeChange: [keepAssignee(context), keepStage(context)],
      ...(options.payments && { afterChange: [stopInTrash(context)] }),
      beforeDelete: [...(options.payments ? [keepWhilePaying(context)] : []), remember(context, slugs.deliveries, 'response'), ...(options.uploads ? [remember(context, slugs.files, 'response')] : []), rememberForm(context)],
      afterDelete: [forget(context), async ({ id, req }) => {
        const form = formsOf(req).get(id)
        formsOf(req).delete(id)
        if (form === null || form === undefined) return
        try {
          await givePlacesBack(context, req.payload, { form, id }, req)
        } catch (error) {
          // With transactions, this brings the response back. Without, it is gone, and its place comes free later: see `dropGone`.
          if (await inTransaction(req)) throw isConflict(error) ? sayConflict('Someone else is getting a place in this form right now. Try again.') : error
          req.payload.logger.error({ msg: `[payload-forms] could not give back the place of response ${id} yet: ${safeMessage(error)}` })
        }
      }],
    },
  }

  const deliveries: CollectionConfig = {
    slug: slugs.deliveries,
    labels: { singular: 'Follow-up', plural: 'Follow-ups' },
    admin: { group, hidden: true },
    // Written only by the plugin while it works through them.
    access: { create: nobody, read, update: nobody, delete: nobody },
    versions: false,
    ...withoutAuthors,
    fields: [
      idField,
      { name: 'form', type: 'relationship', relationTo: slugs.forms, index: true },
      { name: 'response', type: 'relationship', relationTo: slugs.responses, index: true },
      { name: 'followUp', type: 'json', required: true },
      { name: 'settings', type: 'json', hidden: true },
      // Only the site's own code can update a delivery. It can still ask for another try, but never takes back what happened meanwhile.
      ...([
        { name: 'status', type: 'select', required: true, defaultValue: 'waiting', options: ['waiting', 'sending', 'sent', 'failed'] },
        { name: 'attempts', type: 'number', required: true, defaultValue: 0 },
        // Counts every try, also after someone pressed "Try again". A server that lost its turn sees it here.
        { name: 'tries', type: 'number', required: true, defaultValue: 0 },
        { name: 'nextAttemptAt', type: 'date' },
        { name: 'finishedAt', type: 'date' },
        { name: 'error', type: 'text' },
        { name: 'record', type: 'json' },
      ] satisfies Field[]).flatMap((field) => onlyChanges<Field>(field)),
    ],
    indexes: [{ fields: ['status', 'nextAttemptAt'] }],
  }

  const files = options.uploads ? { files: fileCollection(context, { create: nobody, read: readFiles(context, read), update: nobody, delete: nobody }) } : {}
  const all: Partial<Record<keyof typeof slugs, CollectionConfig>> = { forms, versions, responses, deliveries, locks: lockCollection(slugs.locks), places: placesCollection(slugs.places), ...(options.insights !== false && { counts: countsCollection(slugs.counts) }), ...files }
  for (const { slug, fields } of Object.values(all)) context.fields.set(slug, new Set(fields.flatMap((field) => ('name' in field ? [field.name] : []))))
  return (Object.entries(all) as [keyof typeof slugs, CollectionConfig][]).map(([name, collection]) => exactRules(options.overrides?.[name]?.(collection) ?? collection))
}

/**
 * Stage and status say the same thing, one in the form's own words. Whichever
 * someone changes decides. A response in a stage always has the status of that
 * stage, and one that leaves its stage keeps its status unless that changes too.
 */
const keepStage = ({ slugs }: FormsContext): CollectionBeforeChangeHook => async ({ data, operation, originalDoc, req }) => {
  if (operation !== 'update' || !originalDoc) return data
  // Payload fills in what wasn't sent, so only a difference says that someone changed it.
  const [before, stage] = [originalDoc.stage || null, data.stage === undefined ? originalDoc.stage || null : data.stage || null]
  const moved = data.status !== undefined && data.status !== originalDoc.status
  if (stage === null) return data.stage === undefined ? data : { ...data, stage }
  // Whoever may change a response may not always read its form.
  const form = await req.payload.findByID({ collection: slugs.forms, id: isRecord(originalDoc.form) ? originalDoc.form.id as number : originalDoc.form, draft: false, depth: 0, disableErrors: true, select: { stages: true } as never, req, overrideAccess: true }) as { stages?: unknown } | null
  const found = readStages(form?.stages).find(({ id }) => id === stage)
  if (!found && stage !== before) throw new APIError('This form has no such stage. It may have been changed.', 400, null, true)
  const status = found && (found.done ? 'done' : 'open')
  if (stage === before && moved && data.status !== status) return { ...data, stage: null }
  return status ? { ...data, status } : data
}

/** The form can say later that a stage finishes a response, or no longer does. Then the responses in it follow. */
async function restage({ slugs }: FormsContext, req: PayloadRequest, id: number | string) {
  const form = await req.payload.findByID({ collection: slugs.forms, id, draft: false, depth: 0, disableErrors: true, select: { stages: true } as never, req, overrideAccess: true }) as { stages?: unknown } | null
  const stages = readStages(form?.stages)
  for (const [status, ids] of [['done', stages.filter(({ done }) => done)], ['open', stages.filter(({ done }) => !done)]] as const) {
    const where: Where = { and: [{ form: { equals: id } }, { stage: { in: ids.map((stage) => stage.id) } }, { status: { not_equals: status } }] }
    // There can be thousands, and nothing else about them changes.
    if (ids.length && (await req.payload.count({ collection: slugs.responses, where, req, overrideAccess: true })).totalDocs) await req.payload.db.updateMany({ collection: slugs.responses, where, data: { status }, req, returning: false }).catch((error: unknown) => {
      // Someone moved one of them in the meantime. On MongoDB, that undoes the change to the form.
      throw isConflict(error) ? changedMeanwhile() : error
    })
  }
}

/** Only someone the user can see. Anything else would tell who else there is. */
const keepAssignee = ({ users }: FormsContext): CollectionBeforeChangeHook => async ({ data, originalDoc, overrideAccess, req }) => {
  const idOf = (value: unknown) => (isRecord(value) ? value.id : value) ?? null
  const [assignee, before] = [idOf(data?.assignee), idOf(originalDoc?.assignee)]
  if (overrideAccess || assignee === null || String(assignee) === String(before)) return data
  const id = toIdOf(users, req.payload, assignee)
  // Someone who sees nobody can still take a response.
  const me = req.user?.collection === users && String(req.user.id) === String(id)
  if (id === undefined || !(me || await maySee(req, users, id).catch(() => false))) {
    throw new APIError('There is nobody like that to assign it to.', 400, null, true)
  }
  return data
}

/**
 * Keeps a permanent copy of what was published, unless nothing changed. It runs
 * after the form itself is saved, in the same transaction where the database
 * has them. Without one (SQLite by default), a failure here leaves the previous
 * version live, and publishing again repairs it.
 */
async function saveVersion(context: FormsContext, req: PayloadRequest, id: number | string, checked: boolean) {
  const { slugs } = context
  // Read again, because the caller may have asked for only some fields. The user was just allowed to save it.
  const form = await req.payload.findByID({ collection: slugs.forms, id, draft: false, depth: 0, disableErrors: true, req, overrideAccess: true }) as unknown as { id: number | string; _status?: string; definition: unknown; followUps?: unknown; extensions?: unknown; keepDays?: number | null } | null
  if (form?._status !== 'published' || !isRecord(form.definition)) return
  const settingsOf = ({ followUps, extensions, automatic, keepDays }: Partial<Pick<VersionDoc, 'followUps' | 'extensions' | 'automatic' | 'keepDays'>>) =>
    ({ followUps: followUps ?? null, extensions: withoutEmpty(extensions, VERSIONS) ?? null, automatic: automatic ?? null, keepDays: keepDays ?? null })
  const { planned: automatic, problems } = planAutomatic(context.options, { definition: form.definition as unknown as FormDefinition, extensions: form.extensions }, context.types, context.options.followUps?.actions ?? [])
  // It was checked before saving. An extension that says something else now may not get that past the check.
  if (problems.length) throw new APIError(problems.join(' '), 400, undefined, true)
  const settings = settingsOf({ ...form, automatic: automatic.length ? automatic : null })
  await bookTogether(context, req, form, form.definition as unknown as FormDefinition)
  const latest = await latestVersion(context, req.payload, form.id, req)
  if (checked) await refuseShorter(context, req, form.id, form.keepDays, latest?.keepDays)
  const same = (one: unknown, other: unknown) => stableStringify(one) === stableStringify(other)
  if (latest && same(withoutEmpty(latest.definition, 'versions'), withoutEmpty(form.definition, 'versions'))) {
    if (!same(settingsOf(latest), settings)) {
      // While Payload restores a form, it takes what isn't given here for empty, in this collection too. So this isn't part of that, and the rest of the request still is.
      await req.payload.update({ collection: slugs.versions, id: latest.id, data: settings as never, depth: 0, req: isolateObjectProperty(req, 'context'), context: { isRestoringVersion: false }, overrideAccess: true })
    }
    return
  }
  await req.payload.create({
    collection: slugs.versions,
    data: { form: form.id, number: (latest?.number ?? 0) + 1, definition: form.definition, ...settings } as never,
    req,
    // Nobody may write versions directly. The user was allowed to publish the form.
    overrideAccess: true,
  })
}

/** A form with choices from a collection shares a register with all others that have them. */
async function bookTogether(context: FormsContext, req: PayloadRequest, form: { id: number | string }, definition: FormDefinition) {
  const refuse = (message: string) => new APIError(message, 400, undefined, true)
  let home: string | undefined
  try { home = sharedHome(context, definition, form as unknown as Record<string, unknown>) } catch (error) { throw refuse(safeMessage(error)) }
  if (home === undefined) return
  const problem = await joinRegister(context, req.payload, form.id, home, req)
  if (problem === 'busy') throw changedMeanwhile()
  // Two registers would each give out the last place.
  if (problem) throw refuse(problem === 'taken' ? NEEDS_COPY.taken : NEEDS_COPY.elsewhere)
}

/** An empty note about versions says as much as none. */
const withoutEmpty = (data: unknown, key: string): unknown => {
  if (!isRecord(data) || !isRecord(data[key]) || Object.keys(data[key]).length) return data
  const { [key]: _, ...rest } = data
  return rest
}

const changedMeanwhile = () => new APIError('Someone else changed this form in the meantime.', 409, null, true)

/**
 * What belongs to a document is deleted after it. Payload can still refuse a
 * deletion once `beforeDelete` ran, for example while someone else has the
 * document open, and without transactions nothing would bring the rest back.
 * The database clears the relationships, so the ids are looked up before.
 */
type Parts = Map<string, Map<CollectionSlug, { field: string; ids: (number | string)[] }>>
const partsOf = (req: PayloadRequest) => (req.context.payloadFormsParts ??= new Map()) as Parts
const remember = ({ slugs }: FormsContext, part: CollectionSlug, field: string): CollectionBeforeDeleteHook => async ({ id, req, collection }) => {
  // Payload has already checked that this user may delete the document.
  const { docs } = await req.payload.find({ collection: part, where: { [field]: { equals: id } }, depth: 0, pagination: false, select: {}, req, overrideAccess: true })
  const parts = partsOf(req)
  const owner = `${collection.slug}:${id}`
  // Replaces what an earlier, refused deletion left here.
  parts.set(owner, new Map(parts.get(owner)).set(part, { field, ids: docs.map((doc) => (doc as { id: number | string }).id) }))
  if (docs.length) await noteDeletion(req, slugs.locks, { owner: collection.slug as CollectionSlug, id, part, field })
}
const forget = ({ slugs }: FormsContext): CollectionAfterDeleteHook => async ({ id, req, collection }) => {
  const parts = partsOf(req)
  const owner = `${collection.slug}:${id}`
  for (const [part, { field, ids }] of parts.get(owner) ?? []) {
    if (!ids.length) continue
    const { errors } = await req.payload.delete({ collection: part, where: { id: { in: ids } }, depth: 0, req, overrideAccess: true })
    // Payload only lists them. With transactions this brings everything back. Without, `deleteLeftovers` finishes it.
    if (errors.length) {
      req.payload.logger.error({ msg: `[payload-forms] could not delete everything in "${part}": ${undeleted(errors)}` })
      throw new APIError('Not everything that belongs to this could be deleted. Try again, or ask your developer to look at the server’s log.', 500, null, true)
    }
    await clearDeletion(req, slugs.locks, { owner: collection.slug as CollectionSlug, id, part, field })
  }
  parts.delete(owner)
}

/** The form of each response that is being deleted. What Payload hands on afterwards has only the fields the caller asked for. */
const formsOf = (req: PayloadRequest) => (req.context.payloadFormsDeleting ??= new Map<unknown, number | string>()) as Map<unknown, number | string>
const rememberForm = (context: FormsContext): CollectionBeforeDeleteHook => async ({ id, req }) => {
  const form = (await lookAgain(context, req.payload, id, req))?.form
  if (form !== undefined && form !== null) formsOf(req).set(id, form)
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

const undeleted = (errors: { id: number | string; message: string }[]) => errors.map(({ id, message }) => `${id} (${message})`).join(', ')

/** Finishes deletions that stopped halfway. The database has emptied the relationship by then. Files are tidied up with the abandoned ones. */
export async function deleteLeftovers({ slugs }: FormsContext, payload: Payload): Promise<void> {
  for (const [collection, field] of [[slugs.deliveries, 'response'], [slugs.versions, 'form']] as const) {
    const { errors } = await payload.delete({ collection, where: { [field]: { exists: false } }, depth: 0, overrideAccess: true })
    if (errors.length) payload.logger.error({ msg: `[payload-forms] could not tidy up "${collection}": ${undeleted(errors)}` })
  }
  await finishDeletions(payload, slugs.locks)
}
