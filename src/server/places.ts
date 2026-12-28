import { randomInt } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { CollectionConfig, Payload, PayloadRequest } from 'payload'
import { FORM_POOL, LIMITS, placeLimits, placesFor, type Answers } from '../core/index.js'
import { isRecord, stableStringify } from '../core/util.js'
import { decrypt, encrypt, isEncrypted } from './encrypt.js'
import { idField } from './ids.js'
import { latestVersion, toId, type VersionDoc } from './live.js'
import { safeMessage } from './log.js'
import { alone, isMongo } from './mongo.js'
import type { FormsContext } from './options.js'
import { deliver } from './followUps.js'
import { withoutAuthors } from './payloads.js'
import { settleOverdue } from './payments.js'
import { settleStarted } from './responses.js'
import { DOC_POOL, limitsNow, offersIn } from './sources.js'
import { updateIf } from './updateIf.js'

/*
 * Who has a place. Everything that one response can take together is in one
 * register, and it alone decides. A change counts only if the register is still
 * as it was read: the database looks and writes in one step, so of two people
 * who want the last place, one has to look again. This works with and without
 * transactions.
 *
 * A form has a register of its own, unless it takes choices from a collection.
 * Then it shares one with all forms that do, because a course has as many places
 * as it has, whichever form offers it. What is stored under the id of the form
 * says which: it is either the register, or only names the shared one. That is
 * one document, so whoever books while a form moves notices.
 *
 * A form never leaves a shared register, and it can't move there once anyone has
 * a place or waits in its own. Two registers would each give out the last place.
 *
 * What a response says about its place is a copy, for lists and filters.
 */

type Id = number | string
interface Entry {
  /** The form it was sent with. */
  form: string
  amount: number
  /** Each of these loses `amount` places. Exactly what was taken, so a later change to the form can't alter it. */
  pools: string[]
  /** When it got here, in milliseconds. */
  at: number
  /** The attempt that gave this place, when someone from the team did. Only that attempt may take it back. */
  turn?: string
  /** Only counted, while its response was `free`: nobody has asked yet whether there is a place. See `StartedResponse`. */
  free?: true
  /** Its entry on the waiting list, for when that attempt comes to nothing. */
  waited?: Waiting
}
type Waiting = Entry & { for: string[] }
/** A form in this register. */
interface Known {
  /** The published version it was counted for. After another one, all of its responses have to be counted again: it may not have had limits. */
  version: string
  /** When its stored responses were last counted. */
  counted: number
}
interface Ledger {
  forms: Record<string, Known>
  taken: Record<string, Entry>
  /** Whoever waits, and what was too full for them. They take no place. */
  waiting: Record<string, Waiting>
  /** How many places documents had when someone last asked for one. For when they are gone. */
  limits: Record<string, number | null>
}
/** The sums of a ledger, in a field of their own: a form is opened far more often than sent, and everyone who has a place is a lot to read each time. */
interface Totals {
  /** Of the register they were added up from. */
  revision?: number
  forms: Record<string, Known>
  limits: Ledger['limits']
  taken: Record<string, number>
  waiting: (Pick<Waiting, 'form' | 'amount' | 'pools' | 'for'> & { count: number })[]
}
interface Register { id: string; shared: boolean; revision: number; ledger: Ledger }

export type Booking = 'confirmed' | 'waiting' | 'canceled'
/** `null` when nothing it takes can be full. With `free`, no register knows of it: nothing limited the form a moment ago. */
export type Outcome = { booking: 'confirmed' | 'waiting' | null; free?: true } | Full
/** By the names that visitors know, see `PlacesNow`. `never` when it wouldn't even fit if nobody else came. */
export interface Full { full: string[]; left: ReadonlyMap<string, number>; never?: boolean }
/** What a response takes, written down when it was sent: what the form asks can change before it gets a place, and so can the choices. */
export interface Takes { amount: number; /** The places of the documents it picked, by `question:choice`. */ picks: Record<string, string[]> }

const MINUTE = 60_000
/** Longer than any request takes. Younger entries may belong to a response that isn't stored for others to see yet. */
const SETTLED = 10 * MINUTE
/** How long someone who wants a place tries, while others want one at the same moment. */
export const PATIENCE = 20_000
export const pause = (attempt: number) => new Promise((done) => setTimeout(done, randomInt(5, 15 + Math.min(attempt, 40) * 5)))

const empty = (): Ledger => ({ forms: {}, taken: {}, waiting: {}, limits: {} })
/** Nobody but the plugin itself gets to see or change a register. */
const full = { depth: 0, showHiddenFields: true, overrideAccess: true } as const
const secretOf = ({ options }: FormsContext, payload: Payload): string | undefined => {
  const own = options.responses?.encrypt
  return own ? (own === true ? payload.secret : own) : undefined
}
/** MongoDB refuses documents over 16 MB. A form with very many responses can get there, so a long register is compressed. */
const LONG = 4_000_000
const shrink = (payload: Payload, ledger: Ledger): unknown => {
  const text = isMongo(payload) ? JSON.stringify(ledger) : ''
  return text.length > LONG ? { zipped: deflateRawSync(text).toString('base64') } : ledger
}
/** Picks say what someone answered, so they are as private as the answers. The sums too: with one person in a course, they say the same. */
const seal = (context: FormsContext, payload: Payload, value: unknown): unknown => {
  const secret = secretOf(context, payload)
  return secret ? encrypt(value, secret) : value
}
// Without the key, nobody can know how many places are left. Better to say so than to give too many.
const unseal = (context: FormsContext, payload: Payload, stored: unknown): unknown => (isEncrypted(stored) ? decrypt(stored, secretOf(context, payload) ?? payload.secret) : stored)
function unpack(context: FormsContext, payload: Payload, id: string, stored: unknown): Ledger {
  const small = unseal(context, payload, stored)
  const ledger = isRecord(small) && typeof small.zipped === 'string' ? JSON.parse(inflateRawSync(Buffer.from(small.zipped, 'base64')).toString('utf8')) : small
  return { ...empty(), ...(isRecord(ledger) ? before020(id, structuredClone(ledger)) : {}) }
}
/** Of a form whose people have to be counted again before anyone gets a place in this register. */
const UNKNOWN = ''
/**
 * Until 0.2.0, a register was always of one form, and kept what a response picked. While a site is being updated, a
 * server with 0.1 can still write to one that 0.2 has written before. Then only some entries are old. It puts its
 * `version` back, which 0.2 never does, and everything is counted again. Of a shared register, 0.1 even takes everyone
 * out who is older than a few minutes, because it finds no form with that id.
 */
function before020(form: string, ledger: Record<string, unknown>): Partial<Ledger> {
  if (ledger.version === undefined) return ledger
  const { version, counted, forms, limits, taken = {}, waiting = {} } = ledger as { version: string; counted: number; forms?: unknown; limits?: Ledger['limits']; taken?: Record<string, never>; waiting?: Record<string, never> }
  // One that 0.2 wrote has a form already. In a shared register, `form` is the id of the register.
  type Old = Omit<Entry, 'form' | 'pools' | 'waited'> & { form?: string; picks?: string[]; pools?: string[]; waited?: Old }
  const now = ({ picks = [], pools = [FORM_POOL, ...picks], waited, ...entry }: Old): Entry => ({ form, ...entry, pools, ...(waited && { waited: now(waited) as Waiting }) })
  const all = (entries: Record<string, never>) => Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, now(entry)]))
  return { forms: forms ? Object.fromEntries(Object.keys(forms).map((id) => [id, { version: UNKNOWN, counted: 0 }])) : version ? { [form]: { version, counted } } : {}, ...(limits && { limits }), taken: all(taken), waiting: all(waiting) as Record<string, Waiting> }
}

function totalsOf({ forms, limits, taken, waiting }: Ledger): Totals {
  const sums: Record<string, number> = {}
  for (const { amount, pools } of Object.values(taken)) for (const pool of pools) sums[pool] = (sums[pool] ?? 0) + amount
  const groups = new Map<string, Totals['waiting'][number]>()
  for (const { form, amount, pools, for: wanted } of Object.values(waiting)) {
    const key = JSON.stringify([form, amount, pools, wanted])
    const group = groups.get(key)
    if (group) group.count++
    else groups.set(key, { form, amount, pools, for: wanted, count: 1 })
  }
  return { forms, limits, taken: sums, waiting: [...groups.values()] }
}

/** The names of a form's own places. In a shared register, other forms have some too. */
const ownPool = (shared: boolean, form: Id, pool: string) => (!shared ? pool : pool === FORM_POOL ? `form/${form}` : `form/${form}/${pool}`)

interface Row { revision: number; home?: string | null; ledger: unknown; totals?: unknown }
const row = async (context: FormsContext, payload: Payload, id: string, req?: PayloadRequest, select?: Record<string, true>): Promise<Row | null> =>
  await payload.findByID({ collection: context.slugs.places, id, disableErrors: true, ...full, req, ...(select && { select: select as never }) }) as unknown as Row | null

/** The register that decides about this form, or undefined when there is none yet. */
async function read(context: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<Register | undefined> {
  const own = await row(context, payload, String(form), req)
  if (!own) return
  if (!own.home) return { id: String(form), shared: false, revision: own.revision, ledger: unpack(context, payload, String(form), own.ledger) }
  const shared = await row(context, payload, own.home, req)
  if (!shared) throw new Error('The shared register of this form is missing.')
  return { id: own.home, shared: true, revision: shared.revision, ledger: unpack(context, payload, own.home, shared.ledger) }
}
/** Writes a register if it still is as it was read. */
const write = (context: FormsContext, payload: Payload, { id, revision }: Pick<Register, 'id' | 'revision'>, ledger: Ledger, req?: PayloadRequest): Promise<boolean> =>
  updateIf(payload, context.slugs.places, { and: [{ id: { equals: id } }, { revision: { equals: revision } }, { home: { exists: false } }] },
    { revision: revision + 1, ledger: seal(context, payload, shrink(payload, ledger)), totals: seal(context, payload, { ...totalsOf(ledger), revision: revision + 1 }) }, req)

/** Creates it, or leaves the one that is there. */
async function ensure(context: FormsContext, payload: Payload, id: string, home?: string): Promise<Row> {
  const there = await row(context, payload, id, undefined, { home: true, revision: true })
  if (there) return there
  const fresh = empty()
  try {
    await payload.create({ collection: context.slugs.places, data: { id, revision: 0, ...(home ? { home, ledger: {} } : { ledger: seal(context, payload, fresh), totals: seal(context, payload, { ...totalsOf(fresh), revision: 0 }) }) } as never, ...full, ...alone(payload) })
  } catch (error) {
    const now = await row(context, payload, id, undefined, { home: true, revision: true })
    if (!now) throw error
    return now
  }
  return { revision: 0, home, ledger: undefined }
}
/**
 * Makes sure there is a register. Not in a transaction: when two requests make
 * the same one, the database refuses the second, and a transaction wouldn't survive that.
 *
 * With `takes`, also notes that these documents have their places in it, from now on and for good. False when one of
 * them has them elsewhere: it belonged to another tenant when people signed up for it.
 */
export async function openRegister(context: FormsContext, payload: Payload, form: Id, takes?: Takes | null): Promise<boolean> {
  const { home } = await ensure(context, payload, String(form))
  if (!home) return !documentsIn(takes).size
  await ensure(context, payload, home)
  for (const document of documentsIn(takes)) if ((await ensure(context, payload, document, home)).home !== home) return false
  return true
}
const documentOf = (pool: string) => pool.split('/').slice(0, 3).join('/')
const documentsIn = (takes?: Takes | null): Set<string> => new Set(Object.values(takes?.picks ?? {}).flat().map(documentOf))
/** Which of these documents have their places in another register than this one. */
export async function elsewhere({ slugs }: FormsContext, payload: Payload, home: string, documents: readonly string[]): Promise<Set<string>> {
  const { docs } = await payload.find({ collection: slugs.places, where: { and: [{ id: { in: [...documents] } }, { home: { not_equals: home } }] }, pagination: false, select: {}, ...full }) as unknown as { docs: { id: string }[] }
  return new Set(docs.map(({ id }) => id))
}

/**
 * Lets a form book in a shared register from now on, as part of publishing it. Says why not when that could give out
 * places twice: they were counted elsewhere until now.
 */
export async function joinRegister(context: FormsContext, payload: Payload, form: Id, home: string, req: PayloadRequest): Promise<'taken' | 'elsewhere' | 'busy' | undefined> {
  const own = await row(context, payload, String(form), req)
  if (!own) {
    await payload.create({ collection: context.slugs.places, data: { id: String(form), revision: 0, home, ledger: {} } as never, ...full, req })
    return
  }
  if (own.home) return own.home === home ? undefined : 'elsewhere'
  const { taken, waiting } = unpack(context, payload, String(form), own.ledger)
  if (Object.keys(taken).length || Object.keys(waiting).length) return 'taken'
  // Whoever books in it at this moment has to look again, and then finds the way to the shared one.
  const moved = await updateIf(payload, context.slugs.places, { and: [{ id: { equals: String(form) } }, { revision: { equals: own.revision } }, { home: { exists: false } }] }, { revision: own.revision + 1, home, ledger: {}, totals: null }, req)
  return moved ? undefined : 'busy'
}
/** Which shared register a form books in, if any. */
export const homeOf = async (context: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<string | undefined> =>
  (await row(context, payload, String(form), req, { home: true }))?.home ?? undefined

export const deleteRegister = async ({ slugs }: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<void> => {
  await payload.db.deleteMany({ collection: slugs.places, where: { id: { equals: String(form) } }, ...(req && { req }) })
}

const lines = new WeakMap<object, Map<string, Promise<unknown>>>()
/** Nobody waits longer than this for the one in front to finish, in milliseconds. It may be stuck. */
const TURN = 1000
/**
 * One after the other within this server. Only to save work: whoever comes second would have to read everything again.
 * The register itself decides, also between servers, and it doesn't matter when someone goes ahead too early.
 */
async function inLine<Result>({ db }: Payload, id: string, until: number, work: () => Promise<Result>): Promise<Result> {
  if (!lines.has(db)) lines.set(db, new Map())
  const line = lines.get(db)!
  const mine = Promise.race([line.get(id), new Promise((next) => setTimeout(next, Math.max(0, until - Date.now())).unref())]).then(() => { const result = work(); return { result, over: Promise.race([result.catch(() => {}), new Promise((next) => setTimeout(next, TURN).unref())]) } })
  const over = mine.then((started) => started.over)
  line.set(id, over)
  void over.then(() => { if (line.get(id) === over) line.delete(id) })
  return (await mine).result
}

/**
 * Runs `decide` until its change to the register is the one that counts. Without a change, nothing is written.
 * With `once`, it goes on even if someone was faster: whoever only looks must never keep others from getting a place.
 */
async function decideOnce<Result>(context: FormsContext, payload: Payload, find: () => Promise<Register | undefined>, req: PayloadRequest | undefined, decide: (register: Register) => Promise<{ ledger?: Ledger; result: Result }>, { once = false } = {}): Promise<Result> {
  const until = Date.now() + PATIENCE
  let line = ''
  const attempt = async (): Promise<{ result: Result } | undefined> => {
    // It took too long until it was their turn. The visitor may have given up.
    if (line && Date.now() > until) return
    const register = await find()
    if (!register) throw new Error('The register of this form is missing.')
    line = register.id
    const { ledger, result } = await decide(register)
    return !ledger || await write(context, payload, register, ledger, req) || once ? { result } : undefined
  }
  for (let tries = 0; tries === 0 || Date.now() < until; tries++) {
    // Someone in a transaction may already keep the next one waiting in the database.
    const done = await (line && !req ? inLine(payload, line, until, attempt) : attempt())
    if (done) return done.result
    // Someone was faster.
    await pause(tries)
  }
  throw new Error('Too many people want a place in this form at the same moment.')
}

/**
 * Counts responses of a form that the register doesn't know: those sent before the form could
 * be full. What it knows stays as it is, also when what is counted changed since.
 */
async function countStored(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc, shared: boolean, before: Ledger, req?: PayloadRequest): Promise<Ledger | undefined> {
  const published = Date.parse(latest.createdAt)
  const known = before.forms[form]
  const changed = known?.version !== String(latest.id)
  // A response sent just before the limits were published can turn up a moment later.
  if (!changed && known.counted > published + SETTLED) return
  const now = Date.now()
  // Then those who wait can be missing too.
  const lost = known?.version === UNKNOWN
  const { docs } = await payload.find({
    collection: context.slugs.responses, pagination: false, trash: true, ...full, req, select: { ...ANSWERED, booking: true, createdAt: true } as never,
    where: { and: [
      { form: { equals: form } }, { or: [{ state: { exists: false } }, { state: { in: ['accepted', 'free'] } }] }, { or: [{ booking: { exists: false } }, { booking: { in: ['confirmed', ...(lost ? ['waiting'] : [])] } }] },
      // Someone who never paid, from before the form could be full.
      ...(context.options.payments ? [{ or: [{ paymentHold: { exists: false } }, { paymentHold: { not_equals: 'ended' } }] }] : []),
      ...(changed ? [] : [{ createdAt: { greater_than: new Date(published - SETTLED).toISOString() } }]),
    ] },
  })
  const [taken, waiting] = [{ ...before.taken }, { ...before.waiting }]
  // Writing without need would make everyone who wants a place look again.
  let news = changed || now > published + SETTLED
  for (const response of docs as unknown as (Answered & { id: Id; booking?: Booking | null; createdAt: string })[]) {
    const { id, createdAt } = response
    if (before.waiting[id]) continue
    const { amount, pools } = wantedBy(context, form, latest, shared, response, true)
    if (response.booking === 'waiting') {
      // What was too full for them is no longer known, so they wait for all of it. Someone who is getting a place right now has one.
      if (!taken[id]) waiting[id] = { form: String(form), amount, pools, for: pools, at: Date.parse(createdAt) }
      continue
    }
    const entry = taken[id]
    if (!entry || stableStringify(entry.pools) !== stableStringify(pools)) news = true
    const { free: _, ...known } = entry ?? { form: String(form), amount, at: Date.parse(createdAt) }
    taken[id] = { ...known, pools, ...(response.state === 'free' && (!entry || entry.free) && { free: true }) }
  }
  return news ? { ...before, forms: { ...before.forms, [form]: { version: String(latest.id), counted: now } }, taken, waiting } : undefined
}
/** The same for this form, and for all others in the register that have to be counted again. */
async function countForms(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc, shared: boolean, before: Ledger, req?: PayloadRequest): Promise<Ledger | undefined> {
  let ledger = await countStored(context, payload, form, latest, shared, before, req)
  for (const [other, { version }] of Object.entries(before.forms)) {
    if (version !== UNKNOWN || other === String(form)) continue
    const id = toId(context, payload, other)
    const theirs = id === undefined ? undefined : await latestVersion(context, payload, id, req)
    if (theirs) ledger = await countStored(context, payload, id!, theirs, shared, ledger ?? before, req) ?? ledger
    // It was deleted, with everyone in it.
    else { const { [other]: _, ...forms } = (ledger ?? before).forms; ledger = { ...(ledger ?? before), forms } }
  }
  return ledger
}
interface Answered { state?: string | null; answers: unknown; restricted?: string[] | null; takes?: Takes | null }
const ANSWERED = { state: true, answers: true, restricted: true, takes: true }
/** Without what only some people may see: how full a choice is would tell everyone about it. */
const readable = ({ answers, restricted }: Answered): Answers =>
  (isRecord(answers) && !isEncrypted(answers) ? Object.fromEntries(Object.entries(answers).filter(([id]) => !restricted?.includes(id))) : {}) as Answers

interface Wanted { amount: number; pools: string[]; /** The pools again, by what visitors know them as. */ names: Map<string, string[]> }
/**
 * What a response takes, or would take. What it picked from a collection was written down when it was sent.
 *
 * The `first` time, it takes as many places as it was asked for, by the form it was sent with or by the one there is
 * now: an older form must not make a group count as one. From then on it stays as many.
 */
function wantedBy(context: FormsContext, form: Id, latest: VersionDoc, shared: boolean, response: Answered, first = false): Wanted {
  if (isEncrypted(response.takes)) throw new Error('What a response takes can’t be read with the current key.')
  const { amount, picks } = placesFor(latest.definition, readable(response), context.types)
  const takes = response.takes?.picks ?? {}
  const names = new Map([[FORM_POOL, [ownPool(shared, form, FORM_POOL)]]])
  for (const pick of picks) if (!Object.hasOwn(takes, pick)) names.set(pick, [ownPool(shared, form, pick)])
  for (const [pick, pools] of Object.entries(takes)) names.set(pick, pools)
  // Two evenings of one course take one place in the course.
  return { amount: first ? Math.max(response.takes?.amount ?? 1, amount) : response.takes?.amount ?? amount, pools: [...new Set([...names.values()].flat())], names }
}

/** Removes entries whose response is gone or says something else. Deleting one does this right away, unless the server stopped halfway. With `pools`, only looks at entries that take places there. */
async function dropGone(context: FormsContext, payload: Payload, before: Ledger, pools?: ReadonlySet<string>, req?: PayloadRequest): Promise<Ledger | undefined> {
  const old = (entry: Entry) => entry.at < Date.now() - SETTLED && (!pools || entry.pools.some((pool) => pools.has(pool)))
  const ids = [...new Set([...Object.entries(before.taken), ...Object.entries(before.waiting)].filter(([, entry]) => old(entry)).map(([id]) => id))]
  // Only these are looked up. Time goes on meanwhile, and nothing is known about the others.
  const asked = new Set(ids)
  if (!ids.length) return
  const there = new Map<string, { state?: string | null; booking?: Booking | null }>()
  // Databases take only so many values at once.
  for (let at = 0; at < ids.length; at += 500) {
    const { docs } = await payload.find({
      collection: context.slugs.responses, pagination: false, trash: true, ...full, req, select: { state: true, booking: true } as never,
      where: { and: [{ id: { in: ids.slice(at, at + 500) } }, { or: [{ state: { exists: false } }, { state: { not_equals: 'cancelled' } }] }] },
    })
    for (const doc of docs as unknown as { id: Id; state?: string | null; booking?: Booking | null }[]) there.set(String(doc.id), doc)
  }
  // While something happens to a response, what it says about its place may be behind.
  const keep = <Kind extends Entry>(entries: Record<string, Kind>, as: Booking) => Object.fromEntries(Object.entries(entries).filter(([id]) => {
    const response = there.get(id)
    return !asked.has(id) || (response && (response.state || (response.booking ?? 'confirmed') === as))
  }))
  // A server that stopped while it gave someone a place leaves them with one, though their response still says that they wait.
  const back = Object.fromEntries(Object.entries(before.taken).flatMap(([id, entry]) => {
    const response = there.get(id)
    return asked.has(id) && entry.waited && response && !response.state && response.booking === 'waiting' ? [[id, entry.waited] as const] : []
  }))
  const [taken, waiting] = [keep(before.taken, 'confirmed'), { ...back, ...keep(before.waiting, 'waiting') }]
  const gone = (from: object, to: object) => Object.keys(from).length !== Object.keys(to).length
  return gone(before.taken, taken) || gone(before.waiting, waiting) ? { ...before, taken, waiting } : undefined
}

type Limits = ReadonlyMap<string, number | null>
const ownLimits = (shared: boolean, form: Id, latest: VersionDoc): Map<string, number | null> => new Map([...placeLimits(latest.definition)].map(([pool, max]) => [ownPool(shared, form, pool), max]))
interface DocumentLimits { limits: Map<string, number | null>; /** What they really say now, to write down. */ now: Record<string, number | null> }
/** How many places documents have. One that is gone, or can't be read right now, has as many as it last had. */
async function documentLimits(context: FormsContext, payload: Payload, last: Ledger['limits'], pools: Iterable<string>, req?: PayloadRequest): Promise<DocumentLimits> {
  const wanted = [...pools].filter((pool) => pool.startsWith(DOC_POOL))
  if (!wanted.length) return { limits: new Map(), now: {} }
  const now = await limitsNow(context, payload, wanted, req)
  // When nothing is known about it at all, that must not mean that there is no limit.
  return { limits: new Map(wanted.map((pool) => [pool, now.has(pool) ? now.get(pool)! : Object.hasOwn(last, pool) ? last[pool]! : 0])), now: Object.fromEntries(now) }
}
/** The limits that count for a response to this form. */
async function limitsFor(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc, shared: boolean, last: Ledger['limits'], pools: readonly string[], req?: PayloadRequest): Promise<DocumentLimits> {
  const { limits, now } = shared ? await documentLimits(context, payload, last, pools, req) : { limits: new Map<string, number | null>(), now: {} }
  return { limits: new Map([...ownLimits(shared, form, latest), ...limits]), now }
}
const tooSmall = (amount: number, max: number | null | undefined) => max !== undefined && max !== null && max < amount
/** How many are left, for each pool with a limit. Never below zero: a limit can be lowered after people signed up. */
const leftIn = (limits: Limits, taken: Totals['taken']): Map<string, number> => new Map([...limits].flatMap(([pool, max]) => (max === null ? [] : [[pool, Math.max(0, max - (taken[pool] ?? 0))]])))
/**
 * The same for someone who comes now: they don't get what others already wait for. In a shared register, those can wait
 * in another form. Whether they still can get it depends on that form and on everything else they picked, as it is now.
 */
async function leftNow(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc, shared: boolean, limits: Limits, { limits: last, taken, waiting }: Totals, req?: PayloadRequest): Promise<Map<string, number>> {
  const left = leftIn(limits, taken)
  const isFree = (pools: string[]) => pools.some((pool) => left.get(pool))
  // Only those in front of something that isn't full anyway.
  const groups = waiting.filter((group) => isFree(group.for))
  if (!groups.length) return left
  const forms = new Map<string, { list: boolean; own: Limits }>()
  for (const other of new Set(groups.map((group) => group.form))) {
    const theirs = other === String(form) ? latest : await latestVersion(context, payload, other, req)
    forms.set(other, { list: theirs?.definition.places?.waitingList === true, own: theirs ? ownLimits(shared, other, theirs) : new Map() })
  }
  // All at once, however many wait: anyone can join the list, with any combination.
  const documents = shared ? await documentLimits(context, payload, last, new Set(groups.flatMap(({ pools }) => pools)), req) : undefined
  for (const { form: other, amount, pools, for: wanted } of groups) {
    const { list, own } = forms.get(other)!
    // Without a waiting list, those who still wait hold up nobody.
    if (!list || !isFree(wanted)) continue
    // A group that can't fit anymore, because there are fewer places now, must not hold up everyone behind it.
    if (pools.some((pool) => tooSmall(amount, own.get(pool) ?? documents?.limits.get(pool)))) continue
    for (const pool of wanted) if (left.has(pool)) left.set(pool, 0)
  }
  return left
}
const short = ({ amount, pools }: Pick<Wanted, 'amount' | 'pools'>, left: ReadonlyMap<string, number>) => pools.filter((pool) => (left.get(pool) ?? Infinity) < amount)
/** What is too full, by the names that visitors know. */
function sayFull({ names }: Wanted, pools: readonly string[], left: ReadonlyMap<string, number>): Full {
  const found = [...names].filter(([, all]) => all.some((pool) => pools.includes(pool)))
  return { full: found.map(([name]) => name), left: new Map([...names].flatMap(([name, all]) => { const least = Math.min(...all.map((pool) => left.get(pool) ?? Infinity)); return least === Infinity ? [] : [[name, least]] })) }
}

/** Gives a response its places, or puts it on the waiting list. Asked again about the same response, it says the same. */
export async function takePlaces(context: FormsContext, payload: Payload, { form, id }: { form: Id; id: Id }, req?: PayloadRequest): Promise<Outcome> {
  const newest = () => latestVersion(context, payload, form, req)
  const limited = (latest: VersionDoc | undefined) => Boolean(latest && placeLimits(latest.definition).size)
  if (!(await row(context, payload, String(form), req, { home: true }))) {
    if (!limited(await newest())) return { booking: null, free: true }
    // The limits came while this was sent. In a transaction, the next try finds the register.
    if (req) throw new Error('This form was just changed.')
    await openRegister(context, payload, form)
  }
  const response = await payload.findByID({ collection: context.slugs.responses, id, ...full, req, select: ANSWERED as never }) as unknown as Answered
  let tidied = false
  return decideOnce<Outcome>(context, payload, () => read(context, payload, form, req), req, async (register) => {
    const { shared, ledger: stored } = register
    let before = stored
    const there = stored.taken[id]
    if (there) {
      // It was only counted, and has to ask now. Unless another request has accepted it since.
      const state = there.free && (await payload.findByID({ collection: context.slugs.responses, id, disableErrors: true, ...full, req, select: { state: true } as never }) as unknown as Answered | null)?.state
      // Another request is about to look at the limits again. Nobody has decided anything about its place.
      if (state === 'free') return { result: { booking: null, free: true } }
      if (state !== 'open') return { result: { booking: 'confirmed' } }
      const { [id]: _, ...others } = stored.taken
      before = { ...stored, taken: others }
    }
    if (before.waiting[id]) return { result: { booking: 'waiting' } }
    const latest = await newest()
    if (!latest || (!shared && !limited(latest))) return { result: { booking: null, free: true } }
    // Whoever picks from a collection books where its places are, or not at all.
    if (!shared && documentsIn(response.takes).size) throw new Error('This form has no part in the register of its choices.')
    let ledger = await countForms(context, payload, form, latest, shared, before, req) ?? before
    const wanted = wantedBy(context, form, latest, shared, response, true)
    const { limits, now: documents } = await limitsFor(context, payload, form, latest, shared, ledger.limits, wanted.pools, req)
    if (Object.keys(documents).length) ledger = { ...ledger, limits: { ...ledger.limits, ...documents } }
    // A course without places can still get some. Until then, it is full.
    const never = wanted.pools.filter((pool) => limits.get(pool) !== 0 && tooSmall(wanted.amount, limits.get(pool)))
    if (never.length) return { ...(before !== stored && { ledger }), result: { ...sayFull(wanted, never, leftIn(limits, {})), never: true } }
    const list = latest.definition.places?.waitingList === true
    let left = await leftNow(context, payload, form, latest, shared, limits, totalsOf(ledger), req)
    if (short(wanted, left).length && !tidied) {
      tidied = true
      // Nobody is sent away because of a request that never finished. In a transaction, there are none.
      if (!req) await settleStarted(context, payload)
      const fresh = await dropGone(context, payload, ledger, new Set(short(wanted, left)), req)
      if (fresh) left = await leftNow(context, payload, form, latest, shared, limits, totalsOf(ledger = fresh), req)
    }
    const missing = short(wanted, left)
    const entry: Entry = { form: String(form), amount: wanted.amount, pools: wanted.pools, at: Date.now() }
    // Nothing here can be full, but it can become so later. Then this one counts.
    if (!missing.length) return { ledger: { ...ledger, taken: { ...ledger.taken, [id]: entry } }, result: { booking: limited(latest) || wanted.pools.some((pool) => typeof limits.get(pool) === 'number') ? 'confirmed' : null } }
    if (list && Object.values(ledger.waiting).filter((entry) => entry.form === String(form)).length < LIMITS.places) {
      return { ledger: { ...ledger, waiting: { ...ledger.waiting, [id]: { ...entry, for: missing } } }, result: { booking: 'waiting' } }
    }
    const { forms, taken, waiting } = ledger
    // What documents have now isn't worth a write of its own.
    return { ...((forms !== stored.forms || taken !== stored.taken || waiting !== stored.waiting) && { ledger }), result: sayFull(wanted, missing, left) }
  })
}

/** Whether a register decides who gets into this form. */
export async function isLimited(context: FormsContext, payload: Payload, form: Id): Promise<boolean> {
  const latest = await latestVersion(context, payload, form)
  return Boolean(latest && placeLimits(latest.definition).size) || await homeOf(context, payload, form) !== undefined
}

/** What to keep with a response that loses its place: how many it had. The register forgets it, and what the form asks can change until it gets one again. */
export async function keepAmount(context: FormsContext, payload: Payload, { form, id }: { form: Id; id: Id }, req?: PayloadRequest): Promise<{ takes?: unknown }> {
  const ledger = (await read(context, payload, form, req))?.ledger
  const entry = ledger?.taken[id] ?? ledger?.waiting[id]
  if (!entry) return {}
  // Also of one in the trash: putting it there is what cancels its place.
  const { takes } = (await payload.findByID({ collection: context.slugs.responses, id, trash: true, disableErrors: true, ...full, req, select: ANSWERED as never }) ?? {}) as unknown as Partial<Answered>
  return takes?.amount === entry.amount || isEncrypted(takes) ? {} : { takes: seal(context, payload, { picks: {}, ...takes, amount: entry.amount }) }
}

/** Which attempt a response has its place from, to take back that one only. */
export const placeFrom = async (context: FormsContext, payload: Payload, { form, id }: { form: Id; id: Id }, req?: PayloadRequest): Promise<{ turn?: string }> =>
  ({ turn: (await read(context, payload, form, req))?.ledger.taken[id]?.turn })

/** Takes a response off the register, with its places. With `only`, a place from another attempt stays. With `wait`, it goes back to the waiting list if it came from there. */
export async function givePlacesBack(context: FormsContext, payload: Payload, { form, id, only, wait }: { form: Id; id: Id; only?: { turn?: string }; wait?: boolean }, req?: PayloadRequest): Promise<void> {
  if (!(await row(context, payload, String(form), req, { home: true }))) return
  await decideOnce(context, payload, () => read(context, payload, form, req), req, async ({ ledger }) => {
    const { [id]: found, ...others } = ledger.taken
    const taken = only && found && found.turn !== only.turn ? ledger.taken : others
    const { [id]: before, ...rest } = ledger.waiting
    const again = wait ? before ?? (taken === others ? found?.waited : undefined) : undefined
    const waiting = again ? { ...rest, [id]: again } : rest
    // Written also when it wasn't there: someone may be counting stored responses right now, with this one among them.
    return { ledger: { ...ledger, taken, waiting }, result: undefined }
  })
}

/**
 * Gives a place to someone who waits or whose place was canceled. `over` also
 * when it is full, or says who may do that to these documents: their places are
 * for every form. With `behind`, nobody from the team decided this, and others
 * who wait come first. A place that is still there from before now belongs to
 * this `turn`, so whoever was about to take it back leaves it.
 *
 * It doesn't matter whether a document still takes new people: a course whose
 * sign-up is over can still have a place for the next one who waits.
 */
export async function grantPlaces(context: FormsContext, payload: Payload, { form, id, turn, over = false, behind = false }: { form: Id; id: Id; turn: string; over?: Over; behind?: boolean }, req?: PayloadRequest): Promise<Granted> {
  const response = await payload.findByID({ collection: context.slugs.responses, id, ...full, req, select: ANSWERED as never }) as unknown as Answered
  return decideOnce<Granted>(context, payload, () => read(context, payload, form, req), req, async (register) => {
    const { shared, ledger: before } = register
    const latest = await latestVersion(context, payload, form, req)
    if (!latest) return { result: { ok: true } }
    let ledger = (shared || placeLimits(latest.definition).size ? await countForms(context, payload, form, latest, shared, before, req) : undefined) ?? before
    const { [id]: waited, ...waiting } = ledger.waiting
    const had = ledger.taken[id]
    const wanted = had ?? { ...wantedBy(context, form, latest, shared, response), ...(waited && { amount: waited.amount }) }
    const { limits, now: documents } = await limitsFor(context, payload, form, latest, shared, ledger.limits, wanted.pools, req)
    ledger = { ...ledger, limits: { ...ledger.limits, ...documents } }
    const totals = totalsOf({ ...ledger, waiting })
    // The team decides who is next, so others who wait don't count then.
    const missing = had ? [] : short(wanted, behind ? await leftNow(context, payload, form, latest, shared, limits, totals, req) : leftIn(limits, totals.taken))
    const exceeded = [...new Set(missing.filter((pool) => pool.startsWith(DOC_POOL)).map(documentOf))]
    if (missing.length && !over) return { result: { ok: false, exceeded } }
    if (exceeded.length && typeof over === 'function' && !(await over(exceeded))) return { result: { ok: false, denied: true } }
    return { ledger: { ...ledger, waiting, taken: { ...ledger.taken, [id]: { form: String(form), amount: wanted.amount, pools: wanted.pools, at: Date.now(), turn, ...((waited ?? had?.waited) && { waited: waited ?? had?.waited }) } } }, result: { ok: true } }
  })
}

/** Whether the team may give more places than there are. */
export type Over = boolean | ((documents: string[]) => Promise<boolean>)
type Granted = { ok: boolean; /** There is no place, and this person may not go over the limit. */ denied?: true; /** The documents that are full. */ exceeded?: string[] }

/** By names that visitors know: `form`, and `question:choice` for a choice. */
export interface PlacesNow { limits: Map<string, number>; taken: Map<string, number>; left: Map<string, number>; waiting: number; /** Full, or others wait for it. */ full: string[] }

/** The forms whose responses take places from this one: itself, and those that share its register. */
async function formsIn(context: FormsContext, payload: Payload, form: Id, home: string | undefined): Promise<Id[]> {
  const stored = home === undefined ? undefined : await row(context, payload, home, undefined, { totals: true })
  const { forms = {} } = (stored?.totals ? unseal(context, payload, stored.totals) : {}) as Partial<Totals>
  return [form, ...Object.keys(forms).flatMap((other) => (other === String(form) ? [] : toId(context, payload, other) ?? []))]
}

const lastTidied = new Map<string, number>()
/** Once a minute, for work that every visitor could start. */
const isTime = (key: string): boolean => {
  if ((lastTidied.get(key) ?? 0) >= Date.now() - MINUTE) return false
  if (lastTidied.size > 1000) lastTidied.clear()
  lastTidied.set(key, Date.now())
  return true
}
/** How full a form is right now, or undefined when it can't be full. */
export async function placesNow(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc): Promise<PlacesNow | undefined> {
  const own = placeLimits(latest.definition)
  const offers = offersIn(latest.definition)
  if (!own.size && !offers) return
  await openRegister(context, payload, form)
  const home = await homeOf(context, payload, form)
  const about = `${payload.config.serverURL}:${context.slugs.places}:${form}`
  if (context.options.payments && isTime(`${payload.config.serverURL}:${context.slugs.places}:${home ?? form}:paid`)) {
    // A place that nobody paid for is free again, also when the payment service couldn't say so. Whoever opens the form doesn't wait long for it.
    const work = settleOverdue(context, payload, { forms: await formsIn(context, payload, form, home), limit: 5 }).then(async (ready) => {
      const { background } = context.options.followUps ?? {}
      // One of them can turn out to be paid. What was waiting for that goes out now.
      const send = async () => { for (const id of ready) await deliver(context, payload, id) }
      if (ready.length) await (background ? background(send) : send())
    }).catch((error: unknown) => { payload.logger.error({ msg: `[payload-forms] could not look after the payments of form ${form}: ${safeMessage(error)}` }) })
    await Promise.race([work, new Promise((done) => setTimeout(done, 3000).unref())])
  }
  const shared = home !== undefined
  const limits = ownLimits(shared, form, latest)
  for (const [pool, max] of offers?.limits ?? []) limits.set(pool, max)
  const names = new Map<string, string[]>([...own.keys()].map((pool) => [pool, [ownPool(shared, form, pool)]]))
  for (const [pick, { pools }] of offers?.picks ?? []) names.set(pick, pools)
  // Only the sums, as long as they say everything.
  const stored = await row(context, payload, home ?? String(form), undefined, { revision: true, totals: true })
  const sums = stored?.totals ? unseal(context, payload, stored.totals) as Totals : undefined
  // A server with 0.1 changes the ledger without its sums.
  let totals = sums?.revision === stored?.revision ? sums : undefined
  const known = totals?.forms[form]
  const settled = known?.version === String(latest.id) && known.counted > Date.parse(latest.createdAt) + SETTLED
  let left = totals ? await leftNow(context, payload, form, latest, shared, limits, totals) : undefined
  // A full form gets no responses, so nobody else would notice an entry that a crash left behind.
  const stuck = left && short({ amount: 1, pools: [...new Set([...names.values()].flat())] }, left)
  const tidy = Boolean(stuck?.length) && isTime(about)
  if (!totals || !left || !settled || tidy) {
    const ledger = await decideOnce(context, payload, () => read(context, payload, form), undefined, async ({ ledger: before }) => {
      let ledger = await countForms(context, payload, form, latest, shared, before) ?? before
      if (tidy) {
        await settleStarted(context, payload)
        ledger = await dropGone(context, payload, ledger, new Set(stuck)) ?? ledger
      }
      return { ...(ledger !== before && { ledger }), result: ledger }
    }, { once: true })
    totals = totalsOf(ledger)
    left = await leftNow(context, payload, form, latest, shared, limits, totals)
  }
  const now: PlacesNow = { limits: new Map(), taken: new Map(), left: new Map(), waiting: totals.waiting.filter((group) => group.form === String(form)).reduce((sum, { count }) => sum + count, 0), full: [] }
  for (const [name, pools] of names) {
    // The evening can have room when the course has none. What is left of the tighter one counts.
    const [tightest] = pools.filter((pool) => typeof limits.get(pool) === 'number').sort((a, b) => left.get(a)! - left.get(b)!)
    if (tightest === undefined) continue
    now.limits.set(name, limits.get(tightest)!)
    now.taken.set(name, totals.taken[tightest] ?? 0)
    now.left.set(name, left.get(tightest)!)
    if (!left.get(tightest)) now.full.push(name)
  }
  return now
}

const TIDY = 50
/**
 * Removes what a crash left behind in the registers. A form that is full looks after itself, but the team
 * should see the right numbers for the others too. Sites with many such forms get to all of them in turns.
 */
export async function tidyRegisters(context: FormsContext, payload: Payload): Promise<void> {
  // Those that only name another register have nothing of their own.
  const where = { home: { exists: false } }
  const { totalDocs } = await payload.count({ collection: context.slugs.places, where, overrideAccess: true })
  // Not by the clock: a task that runs every hour would always see the same ones.
  const page = 1 + Math.floor(Math.random() * Math.ceil(totalDocs / TIDY))
  const { docs } = await payload.find({ collection: context.slugs.places, where, limit: TIDY, page, sort: 'id', select: {}, ...full })
  for (const { id } of docs as { id: string }[]) {
    const find = async (): Promise<Register | undefined> => {
      const found = await row(context, payload, id)
      return found && !found.home ? { id, shared: id.startsWith('shared/'), revision: found.revision, ledger: unpack(context, payload, id, found.ledger) } : undefined
    }
    try {
      await decideOnce(context, payload, find, undefined, async ({ ledger: before }) => {
        const ledger = await dropGone(context, payload, before)
        return { ...(ledger && { ledger }), result: undefined }
      }, { once: true })
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not tidy the places in ${id}: ${safeMessage(error)}` })
    }
  }
}

const nobody = () => false
export const placesCollection = (slug: string): CollectionConfig => ({
  slug,
  labels: { singular: 'Form places', plural: 'Form places' },
  admin: { hidden: true },
  access: { create: nobody, read: nobody, update: nobody, delete: nobody },
  versions: false,
  ...withoutAuthors,
  lockDocuments: false,
  fields: [
    // The id of the form, of a shared register, or of a document whose places are in one.
    idField,
    // The shared register that decides instead of this one. Then there is nothing else here.
    { name: 'home', type: 'text' },
    // Goes up with every change.
    { name: 'revision', type: 'number', required: true },
    { name: 'ledger', type: 'json', required: true },
    { name: 'totals', type: 'json' },
  ],
})
