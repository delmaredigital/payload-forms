import type { CollectionConfig, Payload, PayloadRequest } from 'payload'
import { idField } from './ids.js'
import { alone } from './mongo.js'
import type { FormsContext, LiveForm } from './options.js'
import { withoutAuthors } from './payloads.js'
import { inTurn } from './turns.js'
import { updateIf } from './updateIf.js'

/*
 * How far visitors get: a plain number per form, version, day and page. Nothing
 * says who it was or when exactly, so it can't be matched with a response.
 */

type Id = number | string
/**
 * `reached` is how many got to a page, `passed` how many went on from there or
 * sent the form. The difference stopped there. Two numbers, because rules can
 * skip pages: that fewer people see the next one doesn't mean that they left.
 */
export type Counted = 'opened' | 'started' | 'sent' | `reached:${string}` | `passed:${string}`
export interface CountDoc { version: number; day: string; what: Counted; total: number }

const DAY = 86_400_000
/** A little more than the longest time editors can look back. */
const KEEP_DAYS = 400
/** Days start at midnight UTC everywhere, so that several servers agree. */
export const dayOf = (daysAgo = 0): string => new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10)

/** Whether visits to a form are counted. A template is for the team, also when it is published. */
export const isCounted = ({ options }: FormsContext, form: { doc: Readonly<Record<string, unknown>> }): Pick<LiveForm, 'insights'> =>
  (options.insights !== false && form.doc.template !== true ? { insights: true } : {})

/** Adds one to each. The database does the adding, so nobody gets lost when many come at once. */
export const addCounts = (context: FormsContext, payload: Payload, form: Id, version: number, counted: readonly Counted[], day = dayOf()): Promise<void> => inTurn(payload, async () => {
  const collection = context.slugs.counts
  for (const what of counted) {
    const id = [form, version, day, what].join(':')
    const add = () => updateIf(payload, collection, { id: { equals: id } }, { total: { $inc: 1 } })
    if (await add()) continue
    try {
      // The first today. Nobody may use this collection directly.
      await payload.create({ collection, data: { id, form: String(form), version, day, what, total: 1 } as never, depth: 0, overrideAccess: true, ...alone(payload) })
    } catch (error) {
      // Someone else was the first a moment ago.
      if (!(await add())) throw error
    }
    // Once a day for each form, so sites without a cron job don't keep them forever.
    if (what === 'opened') await deleteOldCounts(context, payload, form)
  }
})

export async function deleteOldCounts({ slugs, options }: FormsContext, payload: Payload, form?: Id): Promise<void> {
  if (options.insights === false) return
  await payload.db.deleteMany({ collection: slugs.counts, where: { and: [{ day: { less_than: dayOf(KEEP_DAYS) } }, ...(form === undefined ? [] : [{ form: { equals: String(form) } }])] } })
}
export async function deleteCounts({ slugs, options }: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<void> {
  if (options.insights === false) return
  await payload.db.deleteMany({ collection: slugs.counts, where: { form: { equals: String(form) } }, ...(req && { req }) })
}

const nobody = () => false
export const countsCollection = (slug: string): CollectionConfig => ({
  slug,
  labels: { singular: 'Form count', plural: 'Form counts' },
  admin: { hidden: true },
  access: { create: nobody, read: nobody, update: nobody, delete: nobody },
  versions: false,
  ...withoutAuthors,
  lockDocuments: false,
  // The time of the last visit could be matched with a response.
  timestamps: false,
  fields: [
    // Everything it counts, so that there can only be one.
    idField,
    // Text and no relationship: the database would empty it before the counts are deleted.
    { name: 'form', type: 'text', required: true },
    { name: 'version', type: 'number', required: true },
    { name: 'day', type: 'text', required: true },
    { name: 'what', type: 'text', required: true },
    { name: 'total', type: 'number', required: true },
  ],
  indexes: [{ fields: ['form', 'day'] }],
})
