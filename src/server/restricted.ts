import type { Access, Field, FieldHook, PayloadRequest } from 'payload'
import type { FormDefinition } from '../core/index.js'
import { isRecord } from '../core/util.js'
import { isEncrypted } from './encrypt.js'
import { safeMessage } from './log.js'
import type { FormsContext } from './options.js'

/** The questions whose answers only some people may see. */
export const restrictedIn = ({ pages }: FormDefinition): string[] => pages.flatMap(({ questions }) => questions).filter(({ restricted }) => restricted).map(({ id }) => id)

/** Whether this user may see them. Without a rule nobody may, so taking the rule away never opens anything. */
export function seesRestricted({ options }: FormsContext, req: PayloadRequest): Promise<boolean> {
  const rule = options.access?.readRestricted
  if (!rule) return Promise.resolve(false)
  // Asked once per request, not once per response. The user is part of the key, because a request can be reused for someone else.
  const known = (req.context.payloadFormsSees ??= new Map()) as Map<unknown, Promise<boolean>>
  const before = known.get(req.user)
  if (before) return before
  const answer = Promise.resolve().then(() => rule({ req })).then((may) => may === true, (error: unknown) => {
    req.payload.logger.error({ msg: `[payload-forms] \`access.readRestricted\` failed, so nobody sees restricted answers: ${safeMessage(error)}` })
    return false
  })
  known.set(req.user, answer)
  return answer
}

/** The ids of what has to be left out of a response, if anything. */
async function hidden(context: FormsContext, { siblingData, req, overrideAccess }: Parameters<FieldHook>[0]): Promise<string[] | 'all' | undefined> {
  // The plugin itself and the site's own code see everything, as everywhere in Payload.
  if (overrideAccess) return
  const { id, restricted } = siblingData as { id?: number | string; restricted?: unknown }
  if (Array.isArray(restricted) && !restricted.length) return
  if (await seesRestricted(context, req)) return
  if (Array.isArray(restricted)) return restricted as string[]
  // It is stored with every response, but whoever asks can leave it out of what they ask for.
  const known = (req.context.payloadFormsRestricted ??= new Map()) as Map<unknown, Promise<string[] | 'all' | undefined>>
  if (!known.has(id)) known.set(id, lookUp(context, req, id))
  return known.get(id)
}
async function lookUp({ slugs }: FormsContext, req: PayloadRequest, id: number | string | undefined): Promise<string[] | 'all' | undefined> {
  if (id === undefined) return 'all'
  // Only to find out what this user must not get.
  const doc = await req.payload.findByID({ collection: slugs.responses, id, depth: 0, disableErrors: true, select: { restricted: true } as never, req, overrideAccess: true }) as { restricted?: string[] | null } | null
  return doc ? (doc.restricted?.length ? doc.restricted : undefined) : 'all'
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
  { name: 'restricted', type: 'json', access: { update: () => false }, admin: { hidden: true, disableListColumn: true, disableListFilter: true } },
  // Not stored. Tells those who can't see an answer from those it was never given to.
  { name: 'withheld', type: 'json', virtual: true, admin: { hidden: true, disableListColumn: true, disableListFilter: true }, hooks: { afterRead: [async (args) => { const ids = await hidden(context, args); return ids === 'all' ? undefined : ids }] } },
]

/** Files of restricted questions are as private as the answers. */
export const readFiles = (context: FormsContext, manage: Access): Access => async (args) => {
  const allowed = await manage(args)
  if (!allowed || await seesRestricted(context, args.req)) return allowed
  const open = { restricted: { not_equals: true } }
  return typeof allowed === 'object' ? { and: [allowed, open] } : open
}
