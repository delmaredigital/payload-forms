import { APIError, type Access, type CollectionBeforeChangeHook, type Field, type FieldHook, type PayloadRequest, type Where } from 'payload'
import { sourcesOf, type FormDefinition, type Rule } from '../core/index.js'
import { isRecord } from '../core/util.js'
import { byOwner, fieldsIn, formMatches, ofForm, pathsOf } from './access.js'
import { changedIn, hasResponses, refuseLocalized, storedForm } from './moves.js'
import { isEncrypted } from './encrypt.js'
import { safeMessage } from './log.js'
import type { FormsContext } from './options.js'
import { ask, notIn } from './payloads.js'

/** The questions whose answers only some people may see. */
export const restrictedIn = ({ pages }: FormDefinition): string[] => pages.flatMap(({ questions }) => questions).filter(({ restricted }) => restricted).map(({ id }) => id)

/** The same with the results worked out from them. Publishing asks for that already, but a question can become restricted after someone opened the form. */
export function withResults({ pages }: FormDefinition, restricted: readonly string[]): string[] {
  const all = new Set(restricted)
  // A calculation only looks at earlier questions, so once from top to bottom is enough.
  for (const { questions } of pages) for (const question of questions) if (sourcesOf(question).some((id) => all.has(id))) all.add(question.id)
  return [...all]
}

/**
 * What says something about a restricted answer just by being shown: how many
 * people got to a page for one answer is how many gave it. `questions` has the
 * restricted ones too, and results that were worked out from them.
 */
export function revealing({ pages }: FormDefinition, restricted: Iterable<string>): { pages: string[]; questions: string[] } {
  const questions = new Set(restricted)
  const tells = (rule?: Rule) => Boolean(rule?.conditions.some(({ question }) => questions.has(question)))
  // Rules and calculations only look at earlier questions, so once from top to bottom is enough.
  const found = pages.filter(({ showWhen, questions: all }) => {
    const page = tells(showWhen)
    let because = false
    for (const question of all) {
      const shown = page || tells(question.showWhen)
      if (shown && !question.hidden) because = true
      if (shown || sourcesOf(question).some((id) => questions.has(id))) questions.add(question.id)
    }
    // A page without anything to see is skipped. One question that everybody sees is enough to say nothing.
    return page || (because && !all.some(({ hidden, showWhen }) => !hidden && !showWhen))
  })
  return { pages: found.map(({ id }) => id), questions: [...questions] }
}

/** On which forms this user may see them: all, none, or those that meet a condition. Without a rule nobody may, so taking the rule away never opens anything. */
export const seesRestricted = async (context: FormsContext, req: PayloadRequest): Promise<boolean | Where> => (await askRestricted(context, req)) ?? false
/** The same, or nothing when the rule failed. */
function askRestricted({ options, slugs }: FormsContext, req: PayloadRequest): Promise<boolean | Where | undefined> {
  const rule = options.access?.readRestricted
  if (!rule) return Promise.resolve(false)
  // Asked once per request, not once per response. The user is part of the key, because a request can be reused for someone else.
  const known = (req.context.payloadFormsSees ??= new Map()) as Map<unknown, Promise<boolean | Where | undefined>>
  // A site can let someone in without a user, such as with a key in a header.
  const who = req.user ?? req
  const before = known.get(who)
  if (before) return before
  const answer = Promise.resolve().then(() => ask(rule, slugs.forms, { req })).then((may) => (isRecord(may) ? byOwner(may as Where) : may === true), (error: unknown) => {
    req.payload.logger.error({ msg: `[payload-forms] \`access.readRestricted\` failed, so nobody sees restricted answers: ${safeMessage(error)}` })
    return undefined
  })
  known.set(who, answer)
  return answer
}

/** The ids of what has to be left out of a response, if anything. */
async function hidden(context: FormsContext, { siblingData, req, overrideAccess }: Parameters<FieldHook>[0]): Promise<string[] | 'all' | undefined> {
  // The plugin itself and the site's own code see everything, as everywhere in Payload.
  if (overrideAccess) return
  const { id, form, restricted } = siblingData as { id?: number | string; form?: unknown; restricted?: unknown }
  if (Array.isArray(restricted) && !restricted.length) return
  const sees = await seesRestricted(context, req)
  if (sees === true) return
  // Payload may have put the form itself in place of its id.
  const formId = (isRecord(form) ? form.id : form) as number | string | undefined
  if (Array.isArray(restricted) && (!sees || formId !== undefined)) return sees && await seesThere(context, req, formId!, sees) ? undefined : restricted as string[]
  // It is stored with every response, but whoever asks can leave it out of what they ask for.
  if (id === undefined) return 'all'
  // Only what is stored is kept, and not what follows from it: a request can be reused for someone else.
  const known = (req.context.payloadFormsRestricted ??= new Map()) as Map<unknown, ReturnType<typeof lookUp>>
  if (!known.has(id)) known.set(id, lookUp(context, req, id))
  const doc = await known.get(id)
  if (!doc) return 'all'
  if (!doc.restricted?.length || (sees && await seesThere(context, req, doc.form, sees))) return
  return doc.restricted
}
async function lookUp(context: FormsContext, req: PayloadRequest, id: number | string) {
  // Only to find out what this user must not get.
  return await req.payload.findByID({ collection: context.slugs.responses, id, depth: 0, disableErrors: true, select: { restricted: true, form: true } as never, req, overrideAccess: true }) as { form: number | string; restricted?: string[] | null } | null
}

/** Asked once per form and request, because a list of responses mostly has only one. */
function seesThere(context: FormsContext, req: PayloadRequest, form: number | string, where: Where): Promise<boolean> {
  const known = (req.context.payloadFormsSeesThere ??= new Map()) as Map<Where, Map<unknown, Promise<boolean>>>
  // The condition is part of the key, because it belongs to one user.
  if (!known.has(where)) known.set(where, new Map())
  const forms = known.get(where)!
  if (!forms.has(form)) forms.set(form, formMatches(context, req, form, where))
  return forms.get(form)!
}

/** Whether this user may see them on this form. */
export const seesRestrictedOn = async (context: FormsContext, req: PayloadRequest, form: number | string): Promise<boolean> => {
  const sees = await seesRestricted(context, req)
  return typeof sees === 'boolean' ? sees : seesThere(context, req, form, sees)
}

/** What a form says. A rule on who sees restricted answers can look at anything else. */
const CONTENT = new Set(['definition', 'followUps', 'extensions', 'autosaved', 'id', 'createdAt', 'updatedAt', 'deletedAt', 'createdBy', 'updatedBy', '_status'])

/**
 * Where a condition decides who sees restricted answers, changing the form can
 * change who does. Someone could move a form to a team they lead, and read what
 * they weren't meant to. So only those who may see the answers can do that.
 */
export const keepRestricted = (context: FormsContext): CollectionBeforeChangeHook => async ({ data, operation, originalDoc, overrideAccess, req }) => {
  if (overrideAccess || !context.options.access?.readRestricted) return data
  const sees = await askRestricted(context, req)
  if (typeof sees === 'boolean') return data
  if (operation !== 'update') {
    // Better now than when someone wants to change it.
    if (sees) refuseLocalized(req, fieldsIn(sees), req.payload.collections[context.slugs.forms]!.config.flattenedFields)
    return data
  }
  const id = originalDoc.id as number | string
  const { flattenedFields } = req.payload.collections[context.slugs.forms]!.config
  // When the rule failed, any of them could be the one that decides.
  const paths = sees ? fieldsIn(sees) : pathsOf(flattenedFields).filter((name) => !CONTENT.has(name))
  if (sees) refuseLocalized(req, paths, flattenedFields)
  // Compared with the form itself and not with its latest draft, because the form decides.
  const changed = changedIn(paths, data, await storedForm(context, req, id), flattenedFields)
  if (!changed.length || (sees && await formMatches(context, req, id, sees)) || !(await hasResponses(context, req, id))) return data
  throw new APIError(`You can’t change ${changed.map((name) => `“${name}”`).join(', ')} on this form, because it decides who sees its restricted answers. Ask someone who may see them.`, 403, null, true)
}

/** Leaves restricted answers out before anything gets to someone who may not see them. Runs after they are decrypted. */
export const hideRestricted = (context: FormsContext): FieldHook => async (args) => {
  const ids = await hidden(context, args)
  const { value } = args
  if (ids === 'all') return {}
  return ids && isRecord(value) && !isEncrypted(value) ? Object.fromEntries(Object.entries(value).filter(([id]) => !ids.includes(id))) : value
}

/**
 * Payload asks this without a document before it filters or sorts by a field.
 * Someone could otherwise find out a restricted answer by guessing it.
 */
export const noFilters = ({ doc, data }: { doc?: unknown; data?: unknown }): boolean => Boolean(doc ?? data)

export const restrictedFields = (context: FormsContext): Field[] => [
  // Which questions were restricted when it was sent. Never says whether they were answered.
  { name: 'restricted', type: 'json', access: { update: () => false }, admin: { hidden: true, ...notIn('column', 'filter') } },
  // Not stored. Tells those who can't see an answer from those it was never given to.
  { name: 'withheld', type: 'json', virtual: true, admin: { hidden: true, ...notIn('column', 'filter') }, hooks: { afterRead: [async (args) => { const ids = await hidden(context, args); return ids === 'all' ? undefined : ids }] } },
]

/** Files of restricted questions are as private as the answers. */
export const readFiles = (context: FormsContext, read: Access): Access => async (args) => {
  const allowed = await read(args)
  const sees = allowed && await seesRestricted(context, args.req)
  if (!allowed || sees === true) return allowed
  const others: Where = { restricted: { not_equals: true } }
  const open: Where = sees ? { or: [others, await ofForm(context, args.req, [sees])] } : others
  return typeof allowed === 'object' ? { and: [allowed, open] } : open
}
