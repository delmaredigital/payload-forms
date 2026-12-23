import { randomInt } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import type { CollectionConfig, Payload, PayloadRequest } from 'payload'
import { countPlaces, LIMITS, placeLimits, placesFor, placesLeft, tooFullFor, type Answers, type PlacesTaken } from '../core/index.js'
import { isRecord } from '../core/util.js'
import { decrypt, encrypt, isEncrypted } from './encrypt.js'
import { idField } from './ids.js'
import { latestVersion, type VersionDoc } from './live.js'
import { alone, isMongo } from './mongo.js'
import type { FormsContext } from './options.js'
import { settleStarted } from './responses.js'
import { updateIf } from './updateIf.js'

/*
 * Who has a place. Each form that can be full has one register, and it alone
 * decides. A change counts only if the register is still as it was read: the
 * database looks and writes in one step, so of two people who want the last
 * place, one has to look again. This works with and without transactions.
 *
 * What a response says about its place is a copy, for lists and filters.
 */

type Id = number | string
interface Entry extends PlacesTaken {
  /** When it got here, in milliseconds. */
  at: number
  /** The attempt that gave this place, when someone from the team did. Only that attempt may take it back. */
  turn?: string
}
interface Ledger {
  /** The published version it was counted for. After another one, all responses have to be counted again: it may not have had limits. */
  version: string
  /** When stored responses were last counted. */
  counted: number
  taken: Record<string, Entry>
  /** Whoever waits, and what was too full for them. They take no place. */
  waiting: Record<string, Entry & { for: string[] }>
}
interface Register { revision: number; ledger: Ledger }

export type Booking = 'confirmed' | 'waiting' | 'canceled'
/** `null` for a form that can't be full. */
export type Outcome = { booking: 'confirmed' | 'waiting' | null } | Full
/** `never` when it wouldn't even fit if nobody else came. */
export interface Full { full: string[]; left: ReadonlyMap<string, number>; never?: boolean }

const MINUTE = 60_000
/** Longer than any request takes. Younger entries may belong to a response that isn't stored for others to see yet. */
const SETTLED = 10 * MINUTE
const TRIES = 40

const empty = (): Ledger => ({ version: '', counted: 0, taken: {}, waiting: {} })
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
/** Picks say what someone answered, so they are as private as the answers. */
const pack = (context: FormsContext, payload: Payload, ledger: Ledger): unknown => {
  const secret = secretOf(context, payload)
  const small = shrink(payload, ledger)
  return secret ? encrypt(small, secret) : small
}
function unpack(context: FormsContext, payload: Payload, stored: unknown): Ledger {
  // Without the key, nobody can know how many places are left. Better to say so than to give too many.
  const small = isEncrypted(stored) ? decrypt(stored, secretOf(context, payload) ?? payload.secret) : stored
  const ledger = isRecord(small) && typeof small.zipped === 'string' ? JSON.parse(inflateRawSync(Buffer.from(small.zipped, 'base64')).toString('utf8')) : small
  return { ...empty(), ...(isRecord(ledger) ? structuredClone(ledger) : {}) }
}

async function read(context: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<Register | undefined> {
  const doc = await payload.findByID({ collection: context.slugs.places, id: String(form), disableErrors: true, ...full, req }) as unknown as { revision: number; ledger: unknown } | null
  return doc ? { revision: doc.revision, ledger: unpack(context, payload, doc.ledger) } : undefined
}

/**
 * Makes sure there is a register. Not in a transaction: when two requests make
 * the same one, the database refuses the second, and a transaction wouldn't survive that.
 */
export async function openRegister(context: FormsContext, payload: Payload, form: Id): Promise<void> {
  if (await read(context, payload, form)) return
  try {
    await payload.create({ collection: context.slugs.places, data: { id: String(form), revision: 0, ledger: pack(context, payload, empty()) } as never, ...full, ...alone(payload) })
  } catch (error) {
    if (!(await read(context, payload, form))) throw error
  }
}
export const deleteRegister = async ({ slugs }: FormsContext, payload: Payload, form: Id, req?: PayloadRequest): Promise<void> => {
  await payload.db.deleteMany({ collection: slugs.places, where: { id: { equals: String(form) } }, ...(req && { req }) })
}

/** Runs `decide` until its change to the register is the one that counts. Without a change, nothing is written. */
async function decideOnce<Result>(context: FormsContext, payload: Payload, form: Id, req: PayloadRequest | undefined, decide: (register: Register) => Promise<{ ledger?: Ledger; result: Result }>): Promise<Result> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const register = await read(context, payload, form, req)
    if (!register) throw new Error('The register of this form is missing.')
    const { ledger, result } = await decide(register)
    if (!ledger) return result
    const { revision } = register
    if (await updateIf(payload, context.slugs.places, { and: [{ id: { equals: String(form) } }, { revision: { equals: revision } }] }, { revision: revision + 1, ledger: pack(context, payload, ledger) }, req)) return result
    // Someone was faster. A short pause of different length each time keeps the same two from meeting again.
    await new Promise((done) => setTimeout(done, randomInt(5, 15 + attempt * 5)))
  }
  throw new Error('Too many people want a place in this form at the same moment.')
}

/**
 * Counts responses the register doesn't know: those sent before the form could
 * be full. What it knows stays as it is, also when what is counted changed since.
 */
async function countStored(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc, before: Ledger, req?: PayloadRequest): Promise<Ledger | undefined> {
  const published = Date.parse(latest.createdAt)
  const changed = before.version !== String(latest.id)
  // A response sent just before the limits were published can turn up a moment later.
  if (!changed && before.counted > published + SETTLED) return
  const now = Date.now()
  const { docs } = await payload.find({
    collection: context.slugs.responses, pagination: false, ...full, req, select: { answers: true, restricted: true, createdAt: true } as never,
    where: { and: [
      { form: { equals: form } }, { or: [{ state: { exists: false } }, { state: { equals: 'accepted' } }] }, { or: [{ booking: { exists: false } }, { booking: { equals: 'confirmed' } }] },
      ...(changed ? [] : [{ createdAt: { greater_than: new Date(published - SETTLED).toISOString() } }]),
    ] },
  })
  const taken = { ...before.taken }
  for (const response of docs as unknown as (Answered & { id: Id; createdAt: string })[]) {
    const { id, createdAt } = response
    if (before.waiting[id]) continue
    const { amount, picks } = placesFor(latest.definition, readable(response), context.types)
    const known = taken[id]
    taken[id] = known ? { ...known, picks } : { amount, picks, at: Date.parse(createdAt) }
  }
  return { ...before, version: String(latest.id), counted: now, taken }
}
interface Answered { answers: unknown; restricted?: string[] | null }
/** Without what only some people may see: how full a choice is would tell everyone about it. */
const readable = ({ answers, restricted }: Answered): Answers =>
  (isRecord(answers) && !isEncrypted(answers) ? Object.fromEntries(Object.entries(answers).filter(([id]) => !restricted?.includes(id))) : {}) as Answers

/** Removes entries whose response is gone or says something else. Deleting one does this right away, unless the server stopped halfway. */
async function dropGone(context: FormsContext, payload: Payload, form: Id, before: Ledger, req?: PayloadRequest): Promise<Ledger | undefined> {
  const old = (entry: Entry) => entry.at < Date.now() - SETTLED
  if (![...Object.values(before.taken), ...Object.values(before.waiting)].some(old)) return
  const { docs } = await payload.find({
    collection: context.slugs.responses, pagination: false, ...full, req, select: { state: true, booking: true } as never,
    where: { and: [{ form: { equals: form } }, { or: [{ state: { exists: false } }, { state: { not_equals: 'cancelled' } }] }] },
  })
  const there = new Map((docs as unknown as { id: Id; state?: string | null; booking?: Booking | null }[]).map((doc) => [String(doc.id), doc]))
  // While something happens to a response, what it says about its place may be behind.
  const keep = <Kind extends Entry>(entries: Record<string, Kind>, as: Booking) => Object.fromEntries(Object.entries(entries).filter(([id, entry]) => {
    const response = there.get(id)
    return !old(entry) || (response && (response.state || (response.booking ?? 'confirmed') === as))
  }))
  const [taken, waiting] = [keep(before.taken, 'confirmed'), keep(before.waiting, 'waiting')]
  const count = (ledger: Pick<Ledger, 'taken' | 'waiting'>) => Object.keys(ledger.taken).length + Object.keys(ledger.waiting).length
  return count({ taken, waiting }) < count(before) ? { ...before, taken, waiting } : undefined
}

/** What someone who comes now can't have: what is full, and what others already wait for. */
function shortFor(latest: VersionDoc, ledger: Ledger, wanted: PlacesTaken): { short: string[]; left: Map<string, number> } {
  const limits = placeLimits(latest.definition)
  const left = placesLeft(limits, countPlaces(Object.values(ledger.taken)))
  // A group that can't fit anymore, because there are fewer places now, must not hold up everyone behind it.
  if (latest.definition.places?.waitingList) for (const { for: pools, ...group } of Object.values(ledger.waiting)) if (!tooFullFor(group, limits).length) for (const pool of pools) if (left.has(pool)) left.set(pool, 0)
  return { short: tooFullFor(wanted, left), left }
}

/** Gives a response its places, or puts it on the waiting list. Asked again about the same response, it says the same. */
export async function takePlaces(context: FormsContext, payload: Payload, { form, id }: { form: Id; id: Id }, req?: PayloadRequest): Promise<Outcome> {
  const limited = async () => { const latest = await latestVersion(context, payload, form, req); return latest && placeLimits(latest.definition).size ? latest : undefined }
  const register = await read(context, payload, form, req)
  if (!register) {
    if (!(await limited())) return { booking: null }
    // The limits came while this was sent. In a transaction, the next try finds the register.
    if (req) throw new Error('This form was just changed.')
    await openRegister(context, payload, form)
  }
  const response = await payload.findByID({ collection: context.slugs.responses, id, ...full, req, select: { answers: true, restricted: true } as never }) as unknown as Answered
  let tidied = false
  return decideOnce<Outcome>(context, payload, form, req, async ({ ledger: before }) => {
    if (before.taken[id]) return { result: { booking: 'confirmed' } }
    if (before.waiting[id]) return { result: { booking: 'waiting' } }
    const latest = await limited()
    if (!latest) return { result: { booking: null } }
    const counted = await countStored(context, payload, form, latest, before, req)
    let ledger = counted ?? before
    const wanted = placesFor(latest.definition, readable(response), context.types)
    const never = tooFullFor(wanted, placeLimits(latest.definition))
    if (never.length) return { result: { full: never, left: placeLimits(latest.definition), never: true } }
    let { short, left } = shortFor(latest, ledger, wanted)
    if (short.length && !tidied) {
      tidied = true
      // Nobody is sent away because of a request that never finished. In a transaction, there are none.
      if (!req) await settleStarted(context, payload)
      const fresh = await dropGone(context, payload, form, ledger, req)
      if (fresh) ({ short, left } = shortFor(latest, ledger = fresh, wanted))
    }
    const entry: Entry = { ...wanted, at: Date.now() }
    if (!short.length) return { ledger: { ...ledger, taken: { ...ledger.taken, [id]: entry } }, result: { booking: 'confirmed' } }
    if (latest.definition.places?.waitingList && Object.keys(ledger.waiting).length < LIMITS.places) {
      return { ledger: { ...ledger, waiting: { ...ledger.waiting, [id]: { ...entry, for: short } } }, result: { booking: 'waiting' } }
    }
    return { ...(ledger !== before && { ledger }), result: { full: short, left } }
  })
}

/** Which attempt a response has its place from, to take back that one only. */
export const placeFrom = async (context: FormsContext, payload: Payload, { form, id }: { form: Id; id: Id }, req?: PayloadRequest): Promise<{ turn?: string }> =>
  ({ turn: (await read(context, payload, form, req))?.ledger.taken[id]?.turn })

/** Takes a response off the register, with its places. With `only`, a place from another attempt stays. */
export async function givePlacesBack(context: FormsContext, payload: Payload, { form, id, only }: { form: Id; id: Id; only?: { turn?: string } }, req?: PayloadRequest): Promise<void> {
  if (!(await read(context, payload, form, req))) return
  await decideOnce(context, payload, form, req, async ({ ledger }) => {
    const { [id]: found, ...others } = ledger.taken
    const taken = only && found && found.turn !== only.turn ? ledger.taken : others
    const { [id]: _waiting, ...waiting } = ledger.waiting
    // Written also when it wasn't there: someone may be counting stored responses right now, with this one among them.
    return { ledger: { ...ledger, taken, waiting }, result: undefined }
  })
}

/**
 * Gives a place to someone who waits or whose place was canceled. `over` also
 * when it is full. A place that is still there from before now belongs to this
 * `turn`, so whoever was about to take it back leaves it.
 */
export async function grantPlaces(context: FormsContext, payload: Payload, { form, id, turn, over = false }: { form: Id; id: Id; turn: string; over?: boolean }, req?: PayloadRequest): Promise<{ ok: boolean }> {
  const response = await payload.findByID({ collection: context.slugs.responses, id, ...full, req, select: { answers: true, restricted: true } as never }) as unknown as Answered
  return decideOnce<{ ok: boolean }>(context, payload, form, req, async ({ ledger: before }) => {
    const latest = await latestVersion(context, payload, form, req)
    if (!latest) return { result: { ok: true } }
    const ledger = (placeLimits(latest.definition).size ? await countStored(context, payload, form, latest, before, req) : undefined) ?? before
    const { [id]: waited, ...waiting } = ledger.waiting
    const had = ledger.taken[id]
    const wanted = had ?? { ...placesFor(latest.definition, readable(response), context.types), ...(waited && { amount: waited.amount }) }
    // The team decides who is next, so others who wait don't count.
    const short = had ? [] : tooFullFor(wanted, placesLeft(placeLimits(latest.definition), countPlaces(Object.values(ledger.taken))))
    if (short.length && !over) return { result: { ok: false } }
    return { ledger: { ...ledger, waiting, taken: { ...ledger.taken, [id]: { amount: wanted.amount, picks: wanted.picks, at: Date.now(), turn } } }, result: { ok: true } }
  })
}

export interface PlacesNow { limits: Map<string, number>; taken: Map<string, number>; left: Map<string, number>; waiting: number; /** Full, or others wait for it. */ full: string[] }

const lastTidied = new Map<string, number>()
/** How full a form is right now, or undefined when it can't be full. */
export async function placesNow(context: FormsContext, payload: Payload, form: Id, latest: VersionDoc): Promise<PlacesNow | undefined> {
  const limits = placeLimits(latest.definition)
  if (!limits.size) return
  await openRegister(context, payload, form)
  const ledger = await decideOnce(context, payload, form, undefined, async ({ ledger: before }) => {
    let ledger = await countStored(context, payload, form, latest, before) ?? before
    const key = `${payload.config.serverURL}:${context.slugs.places}:${form}`
    // A full form gets no responses, so nobody else would notice an entry that a crash left behind.
    if (shortFor(latest, ledger, { amount: 1, picks: [...limits.keys()] }).short.length && (lastTidied.get(key) ?? 0) < Date.now() - MINUTE) {
      if (lastTidied.size > 1000) lastTidied.clear()
      lastTidied.set(key, Date.now())
      await settleStarted(context, payload)
      ledger = await dropGone(context, payload, form, ledger) ?? ledger
    }
    return { ...(ledger !== before && { ledger }), result: ledger }
  })
  const taken = countPlaces(Object.values(ledger.taken))
  const { left } = shortFor(latest, ledger, { amount: 1, picks: [] })
  return { limits, taken, left, waiting: Object.keys(ledger.waiting).length, full: [...left].flatMap(([pool, count]) => (count ? [] : [pool])) }
}

const nobody = () => false
export const placesCollection = (slug: string): CollectionConfig => ({
  slug,
  labels: { singular: 'Form places', plural: 'Form places' },
  admin: { hidden: true },
  access: { create: nobody, read: nobody, update: nobody, delete: nobody },
  versions: false,
  lockDocuments: false,
  fields: [
    // The id of the form.
    idField,
    // Goes up with every change.
    { name: 'revision', type: 'number', required: true },
    { name: 'ledger', type: 'json', required: true },
  ],
})
