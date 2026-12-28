import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { APIError, type CollectionAfterChangeHook, type CollectionBeforeDeleteHook, type Field, type Payload, type PayloadRequest, type Where } from 'payload'
import { canBeFull, formatMoney, givenIn, isOwed, isPaid, isRecord, PAYMENT_STATES, resolveText, type Answers, type Due, type FormDefinition, type PaymentState } from '../core/index.js'
import { fromUnits, HOLD, toUnits } from '../core/payment.js'
import { own, stableStringify } from '../core/util.js'
import type { ResponsePayment } from './actions.js'
import { changeBooking } from './bookings.js'
import { isEncrypted } from './encrypt.js'
import { deliver } from './followUps.js'
import type { Offers } from './sources.js'
import { latestVersion, toId } from './live.js'
import { claim, DELETED, hasNote, leaveNote, release } from './locks.js'
import { safeMessage } from './log.js'
import type { FormInfo, FormsContext } from './options.js'
import type { AccountProblem, FailedRefund, KeyCheck, PaymentAccount, PaymentLook, PaymentPage } from './paymentProvider.js'
import { isLimited, pause, type Booking, type Takes } from './places.js'
import { complete, dueNow, settleGrant, type StartedResponse } from './responses.js'
import { newId } from './ids.js'
import { alone, inTransaction, isMongo, sayConflict } from './mongo.js'
import { inTurn } from './turns.js'
import { updateIf } from './updateIf.js'

/*
 * What has been paid. The payment service decides that, never the browser and
 * never a clock of ours. Whatever happens there only makes us look: what is
 * stored always comes from an answer it gave after the last change. So events
 * may come twice, late or in any order.
 *
 * A response has one payment page at a time. A new one is only made when nobody
 * can pay on the last one anymore, so nobody can pay twice.
 */

type Id = number | string
export interface Attempt {
  /** 0 until the first page is asked for. */
  number: number
  /** Where the visitor filled in the form, to come back to. */
  page: string
  /** What there is to pay, in the smallest unit. */
  units: number
  /** When it was started, in milliseconds. */
  at?: number
  /** When the page closes. */
  until: number
  /** The page at the payment service. Its address is given out only after this is stored. */
  session?: string
  /** Nobody can pay there anymore. */
  over?: boolean
  /** Someone is deleting the response since then, in milliseconds. */
  leaving?: number
}
/** `held` while a place is only kept for the payment, `ended` once that came to nothing. Empty when the place is theirs, or the team decided about it. */
type Hold = 'held' | 'ended'
export interface PaymentDoc extends StartedResponse {
  version: Id; answers: unknown; locale?: string | null; takes?: Takes | null
  payment?: PaymentState | null; paymentAmount?: number | null; paymentCurrency?: string | null; paymentRefunded?: number | null; paymentTest?: boolean | null
  paymentReference?: string | null; paymentLink?: string | null; paidAt?: string | null
  paymentProblem?: PaymentTrouble | null; deletedAt?: string | null
  paymentAccount?: string | null; paymentHold?: Hold | null; paymentAttempt?: Attempt | null; paymentRevision?: number | null; paymentCheckAt?: string | null
}

/** Money that someone has to decide about. `twice` names the other payment for the same response, `deleted` this one. */
export interface PaymentTrouble {
  kind?: 'twice' | 'deleted'; session?: string; reference?: string; link?: string; amount?: number; currency?: string
  /** A refund that didn't get through. `secondRefund` is about the other payment of `twice`. */
  refund?: RefundTrouble; secondRefund?: RefundTrouble
}
/** Stripe says no more than that a refund failed, not when. So this remembers which ones we know, and how much was given back when we last looked. */
export interface RefundTrouble { /** All that is still here. */ amount: number; /** They have given as much back since. */ past?: true; known: string[]; given: number }

const MINUTE = 60_000
const DAY = 1440 * MINUTE
/** How long Stripe can send an event again. */
const AGAIN_DAYS = 30
/** After a page has closed, the service gets this long to say so itself. */
const GRACE = 2 * MINUTE
/** How long someone who wants to change a payment tries, while others change it at the same moment. */
const PATIENCE = 8_000
/** How long a deletion takes at the very most. If the response is still there after that, it wasn't deleted. */
const LEAVING = 10_000
const NEW = { exists: false } as const
/** What the id of a response looks like. */
const ID = /^[\w-]{1,64}$/

/* Setting up */

export const paymentFields = ({ labels: { label } }: FormsContext, sent: { access: { update: () => boolean } }): Field[] => {
  const shown = { readOnly: true, position: 'sidebar', condition: (data: Record<string, unknown>) => Boolean(data?.payment) } as const
  const hidden = { ...sent, hidden: true } as const
  return [
    { name: 'payment', label: label('Payment'), type: 'select', index: true, ...sent, admin: shown, options: PAYMENT_STATES.map((value) => ({ value, label: label(PAYMENT_LABELS[value]) })) },
    { name: 'paymentAmount', label: label('Amount'), type: 'number', ...sent, admin: shown },
    { name: 'paymentCurrency', label: label('Currency'), type: 'text', ...sent, admin: shown },
    { name: 'paymentRefunded', label: label('Refunded amount'), type: 'number', ...sent, admin: shown },
    { name: 'paymentTest', label: label('Test payment'), type: 'checkbox', ...sent, admin: shown },
    // What the payment service calls it, and where to see it there.
    { name: 'paymentReference', label: label('Payment reference'), type: 'text', index: true, ...sent, admin: shown },
    { name: 'paymentLink', type: 'text', ...sent, admin: { hidden: true } },
    { name: 'paidAt', label: label('Paid at'), type: 'date', ...sent, admin: shown },
    { name: 'paymentProblem', type: 'json', ...sent, admin: { hidden: true } },
    // Whose keys it was made with. Later changes to the form don't touch it.
    { name: 'paymentAccount', type: 'text', ...hidden },
    { name: 'paymentHold', type: 'text', index: true, ...hidden },
    { name: 'paymentAttempt', type: 'json', ...hidden },
    // Goes up with every change, so that nobody writes down something that is no longer so.
    { name: 'paymentRevision', type: 'number', ...hidden },
    // When to look at the payment service if it hasn't told us anything by then. Empty when there is nothing to wait for.
    { name: 'paymentCheckAt', type: 'date', index: true, ...hidden },
  ]
}
/** In English, also for the CSV file. */
export const PAYMENT_LABELS: Record<PaymentState, string> = {
  unpaid: 'Not paid', processing: 'On its way', paid: 'Paid', failed: 'Payment failed', partlyRefunded: 'Partly refunded', refunded: 'Refunded', disputed: 'Disputed', disputeLost: 'Dispute lost',
}

/** What the service said about the keys, for as long as this server runs. */
const checked = new WeakMap<PaymentAccount, { at: number; found?: KeyCheck; asking?: Promise<void> }>()
/**
 * Whether the service takes the key, and what the key lacks. Undefined when it
 * can't be reached: that passes, so nobody closes a form because of it. A good
 * answer counts until a payment page is refused. `fresh` is for whoever is
 * setting it up.
 */
async function checkKey(payload: Payload, account: string, connection: PaymentAccount, fresh = false): Promise<KeyCheck | undefined> {
  const known = checked.get(connection)
  if (known?.asking) await known.asking
  else if (!known || Date.now() - known.at > (fresh ? 5_000 : known.found && !known.found.refused ? Infinity : MINUTE)) {
    const next: NonNullable<typeof known> = { at: Date.now(), ...(known?.found && { found: known.found }) }
    next.asking = connection.check(fresh || Boolean(known?.found?.refused)).then((found) => sayKey(payload, account, next, found), (error: unknown) => {
      payload.logger.warn({ msg: `[payload-forms] could not check the key of the payment account “${account}”: ${safeMessage(error)}` })
    }).finally(() => { delete next.asking })
    checked.set(connection, next)
    await next.asking
  }
  return checked.get(connection)?.found
}
/** The log hears about it once, not with every visitor. */
function sayKey(payload: Payload, account: string, known: { found?: KeyCheck }, found: KeyCheck) {
  const before = known.found
  known.found = found
  if (same(before, found) || !(found.refused || found.lacks.length)) return
  const lacks = found.lacks.length ? `, because it lacks these permissions: ${found.lacks.join(', ')}` : ''
  payload.logger.error({ msg: found.refused
    ? `[payload-forms] Stripe refuses the key of the payment account “${account}”${lacks}. Its forms with a payment are closed. Check that the key is complete, and that nobody has deleted, replaced or changed it in Stripe.`
    : `[payload-forms] the key of the payment account “${account}” may not read everything it should${lacks}. Payments show as paid, but refunds, disputes or failed payments can be missing. Add the permissions to the key in Stripe.` })
}

type NotReady = 'none' | 'address' | 'refused' | AccountProblem
/** Whether a form can take money right now, and why not. */
export async function readyFor({ options }: FormsContext, payload: Payload, form: FormInfo, { fresh }: { fresh?: boolean } = {}): Promise<{ account: string; connection: PaymentAccount } | NotReady> {
  const provider = options.payments
  if (!provider) return 'none'
  try {
    const account = await provider.accountOf({ payload, form })
    if (account === undefined) return 'missing'
    const connection = await provider.open(account, payload)
    if (typeof connection === 'string') return connection
    // Otherwise nobody could come back after paying.
    if (!MAY_BE_LOCAL() && !(await originsOf(options, payload, form)).size) return 'address'
    return (await checkKey(payload, account, connection, fresh))?.refused ? 'refused' : { account, connection }
  } catch (error) {
    payload.logger.error({ msg: `[payload-forms] could not find out which payment account form ${form.id} uses: ${safeMessage(error)}` })
    return 'missing'
  }
}
/** For whoever publishes the form. */
export const sayNotReady = (problem: NotReady): string => ({
  none: 'This site can’t take payments yet. Ask your developer to set them up, or remove the payment under Settings.',
  missing: 'Stripe isn’t connected for this form yet. Ask your developer to add its keys, or remove the payment under Settings.',
  live: 'This site has a key for real payments, but only test payments are switched on. Ask your developer.',
  refused: 'Stripe doesn’t accept this site’s key, so nobody could pay. Ask your developer to check the key and its permissions.',
  address: 'This site doesn’t say what its own address is, so nobody could come back after paying. Ask your developer to set `serverURL`, or `origins` of `stripePayments`.',
}[problem])

/**
 * Tells this site from others that take payments with the same account. A copy
 * of the site to try things on has the same forms, and hears of the same events.
 */
const siteOf = (payload: Payload) => Buffer.from(hkdfSync('sha256', payload.secret, '', `payload-forms site ${payload.config.serverURL}`, 9)).toString('base64url')

/* Addresses */

const secretOf = (payload: Payload) => Buffer.from(hkdfSync('sha256', payload.secret, '', 'payload-forms payment', 32))
const signatureOf = (payload: Payload, form: Id, id: Id) => createHmac('sha256', secretOf(payload)).update(`${form}.${id}`).digest('base64url')
/** Lets whoever sent a response see and finish its payment. It says nothing about the answers and opens nothing else. */
export const tokenOf = (payload: Payload, { form, id }: { form: Id; id: Id }): string => `${form}.${id}.${signatureOf(payload, form, id)}`
/** The response a token is for, or undefined when it isn't one of ours or belongs to another form. */
export function readToken(payload: Payload, form: Id, token: unknown): string | undefined {
  const [own, id, given] = typeof token === 'string' && token.length < 300 ? token.split('.') : []
  if (!own || !id || !given || own !== String(form)) return
  const [a, b] = [Buffer.from(given), Buffer.from(signatureOf(payload, own, id))]
  return a.length === b.length && timingSafeEqual(a, b) ? id : undefined
}
export const RETURN = 'pf-payment'
function backTo(page: string, token: string, paid = false): string {
  const url = new URL(page)
  url.searchParams.set(RETURN, paid ? `${token}.paid` : token)
  return url.href
}

const originOf = (value: unknown) => (typeof value === 'string' && URL.canParse(value) ? new URL(value).origin : undefined)
/** Developers often don't say where the site is while it runs on their own computer. */
const MAY_BE_LOCAL = () => process.env.NODE_ENV !== 'production'
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/
/** Where this site is, by its own settings. Never from the request: whoever asks can write any host there. */
async function originsOf(options: FormsContext['options'], payload: Payload, form: FormInfo): Promise<Set<string>> {
  const { serverURL, csrf, cors } = payload.config
  const listed = [serverURL, ...(csrf ?? []), ...(Array.isArray(cors) ? cors : typeof cors === 'object' && Array.isArray(cors?.origins) ? cors.origins : []), ...(await options.payments?.originsOf({ payload, form }) ?? [])]
  return new Set(listed.map(originOf).filter((origin) => origin !== undefined))
}
/** The page of a form, by the site's settings. The only address that goes into emails and to the team. */
export function formPage({ options }: FormsContext, payload: Payload, form: Id): string | undefined {
  const [url, base] = [options.formURL?.replace(':id', String(form)), payload.config.serverURL || undefined]
  return url && URL.canParse(url, base) ? new URL(url, base).href : undefined
}
/**
 * Where a visitor comes back to: the page they say they are on, if it is one of
 * this site's. Otherwise someone could send people through a real payment to a
 * page of their own. What the link answers is taken off, so that no answer
 * reaches the payment service that way.
 */
export async function returnPage(context: FormsContext, req: PayloadRequest, page: unknown, info: FormInfo, definition: FormDefinition): Promise<string | undefined> {
  const form = info.id
  const url = typeof page === 'string' && page.length <= 2_000 && URL.canParse(page) ? new URL(page) : undefined
  if (url && /^https?:$/.test(url.protocol) && ((MAY_BE_LOCAL() && LOCAL.test(url.hostname)) || (await originsOf(context.options, req.payload, info)).has(url.origin))) {
    url.hash = ''
    url.username = url.password = ''
    for (const name of [...Object.keys(givenIn(definition, url.search)), RETURN]) for (const key of [...url.searchParams.keys()]) if (key.toLowerCase() === name.toLowerCase()) url.searchParams.delete(key)
    return url.href
  }
  // Someone who sends the form without our page, such as an app.
  const fallback = formPage(context, req.payload, form)
  if (page === undefined && fallback) return fallback
  req.payload.logger.error({ msg: `[payload-forms] form ${form} can’t take a payment from ${url ? `a page on ${url.origin}` : 'a page without an address'}, because that isn’t known as part of this site. Set \`serverURL\`, or add it to \`origins\` of \`stripePayments\`.` })
}

/* Storing */

/** How long a payment page stays open, in minutes. Without limited places, nobody waits for it. */
const minutesOf = (definition: FormDefinition) => definition.payment?.holdMinutes ?? (canBeFull(definition) ? HOLD.min : HOLD.max)
/** Stripe counts from when it gets the request, and allows neither less nor more. */
const untilOf = (definition: FormDefinition) => Date.now() + Math.min(minutesOf(definition) * MINUTE + MINUTE, DAY - 5 * MINUTE)
const inTime = (at: number) => new Date(at).toISOString()

/** What a response starts with when there is something to pay. */
export function startPayment(due: Due, { account, connection }: { account: string; connection: PaymentAccount }, page: string, definition: FormDefinition) {
  const until = untilOf(definition)
  return {
    payment: 'unpaid', paymentAmount: due.amount, paymentCurrency: due.currency, paymentTest: connection.test, paymentAccount: account, paymentRevision: 0,
    paymentAttempt: { number: 0, page, units: toUnits(due.amount, due.currency), until } satisfies Attempt, paymentCheckAt: inTime(until + GRACE),
  } as const
}

/** Only for the plugin's own bookkeeping. Nothing of this is returned as it is. */
const read = async ({ slugs }: FormsContext, payload: Payload, id: Id): Promise<PaymentDoc | null> =>
  await payload.findByID({ collection: slugs.responses, id, depth: 0, disableErrors: true, trash: true, showHiddenFields: true, overrideAccess: true }) as unknown as PaymentDoc | null
/** Changes a payment if nobody else did since it was read. */
const change = ({ slugs }: FormsContext, payload: Payload, { id, paymentRevision }: PaymentDoc, data: Partial<PaymentDoc>, where: Where[] = []) =>
  updateIf(payload, slugs.responses, { and: [{ id: { equals: id } }, { state: NEW }, { paymentRevision: { equals: paymentRevision ?? 0 } }, ...where] }, { ...data, paymentRevision: (paymentRevision ?? 0) + 1 })

/** Waits for whoever is working on the response, or finishes it for them. */
async function free(context: FormsContext, payload: Payload, doc: PaymentDoc): Promise<Id[]> {
  if (doc.state === 'accepted') { const done = await complete(context, payload, doc); return 'ready' in done ? done.ready : [] }
  if (doc.state === 'granting') return await settleGrant(context, payload, doc) ?? []
  return []
}
/** A request of our own, without a user. */
const nobody = (payload: Payload) => ({ payload, context: {}, headers: new Headers(), query: {}, user: null }) as unknown as PayloadRequest
/** Only as long as the payment is still as it was read. */
const book = (context: FormsContext, payload: Payload, { id, paymentRevision }: PaymentDoc, wanted: 'confirmed' | 'canceled', hold: { from: Hold; to: Hold | null }) =>
  inTurn(payload, () => changeBooking(context, payload, id, wanted, { req: nobody(payload), hold: { ...hold, revision: paymentRevision ?? 0 } }))

async function connectionOf({ options }: FormsContext, payload: Payload, { paymentAccount }: PaymentDoc): Promise<PaymentAccount | undefined> {
  const found = await options.payments?.open(paymentAccount ?? '', payload)
  return typeof found === 'object' ? found : undefined
}

/** The keys a payment was made with, if the site still has them. Test and real payments never see each other. */
async function keysFor(context: FormsContext, payload: Payload, doc: PaymentDoc): Promise<PaymentAccount | undefined> {
  const connection = await connectionOf(context, payload, doc)
  return connection?.test === Boolean(doc.paymentTest) ? connection : undefined
}
/** What becomes of a bank payment that nobody can ask about anymore. */
const GONE: PaymentLook = { state: 'failed' }

/** How the payment stands at the service, or undefined when no page was ever made. */
async function look(context: FormsContext, payload: Payload, doc: PaymentDoc): Promise<PaymentLook | undefined> {
  const { session, until } = doc.paymentAttempt ?? {}
  if (!session) return
  const connection = await keysFor(context, payload, doc)
  // Nobody should pay for something the team has put in the trash.
  const found = await (doc.deletedAt && isOwed(doc.payment) && !doc.paymentAttempt!.over ? connection?.close(session) : connection?.look(session)) ?? { state: 'unknown' as const }
  // The site takes real payments now, or has another test account. No money is in play, so the clock may decide.
  if (found.state === 'unknown' && doc.paymentTest && isOwed(doc.payment) && (until ?? 0) < Date.now()) return doc.payment === 'processing' ? GONE : { state: 'expired' }
  if (found.state === 'unknown') throw new Error(`The payment of response ${doc.id} can’t be found with the keys of the account “${doc.paymentAccount}”.`)
  if (found.state === 'paid' && found.dispute === 'unknown') payload.logger.error({ msg: `[payload-forms] Stripe doesn’t say how the dispute about the payment of response ${doc.id} stands, if there is one, because the key lacks the permission Disputes (Read). Add it to the key in Stripe.` })
  return found
}

type PaidLook = Extract<PaymentLook, { state: 'paid' }>
/** How much of what they gave back never got through, and is still here. `stored` is what we thought was given back. */
function troubleWith({ refunded, failedRefunds, units, currency }: PaidLook, before: RefundTrouble | undefined, stored = 0): RefundTrouble | undefined {
  // The key may not read them.
  if (!failedRefunds || refunded === undefined) return before
  const news = failedRefunds.filter(({ id }) => !before?.known.includes(id))
  if (!before && !news.length) return
  const more = refunded - (before?.given ?? stored)
  // Refunds we hadn't heard of either can have made up for it, but only those made later.
  const madeUp = Math.max(0, Math.min(more + sumOf(news), Math.max(more, ...news.map(({ later }) => later))))
  const left = Math.min((before && !before.past ? toUnits(before.amount, currency) : 0) + sumOf(news) - madeUp, units - refunded)
  return { amount: fromUnits(Math.max(0, left), currency), known: failedRefunds.map(({ id }) => id), given: refunded, ...(left <= 0 && { past: true }) }
}
const sumOf = (refunds: readonly FailedRefund[]) => refunds.reduce((sum, { units }) => sum + units, 0)
function sayRefund(payload: Payload, id: Id, { failedRefunds = [], currency, link, dispute }: PaidLook, now: RefundTrouble | undefined, before: RefundTrouble | undefined) {
  if (!now || now.past || same(now.known, before?.known)) return
  const reason = failedRefunds.find((one) => !before?.known.includes(one.id))?.reason
  payload.logger.error({ msg: `[payload-forms] a refund for response ${id} failed${reason ? ` (${reason})` : ''}, so ${formatMoney(now.amount, currency)} hasn’t reached them. ${dispute ? 'They have also asked their bank for it, so answer that in Stripe first' : 'Pay it back another way, such as by bank transfer, because Stripe usually doesn’t allow another refund to the same card'}${link ? `: ${link}` : '.'}` })
}
/** Without what is empty, and null when nothing is left. */
function troubleOf(trouble: PaymentTrouble): PaymentTrouble | null {
  const left = Object.entries(trouble).filter(([, value]) => value !== undefined)
  return left.length ? Object.fromEntries(left) : null
}

/** What to store because of how the payment stands. */
function decide(doc: PaymentDoc, found: PaymentLook | undefined): { data: Partial<PaymentDoc>; checkAt: number | null } {
  const attempt = doc.paymentAttempt!
  const over = { ...attempt, over: true }
  const about = found && 'reference' in found ? { paymentReference: found.reference ?? null, paymentLink: found.link ?? null } : {}
  // Nobody ever got the address of a page.
  if (!found) return attempt.over || attempt.until < Date.now() || doc.deletedAt ? { data: { paymentAttempt: over }, checkAt: null } : { data: {}, checkAt: attempt.until + GRACE }
  if (found.state === 'open') return { data: {}, checkAt: Math.max(attempt.until, Date.now()) + GRACE }
  if (found.state === 'expired') return { data: { paymentAttempt: over }, checkAt: null }
  if (found.state === 'failed') return { data: { payment: 'failed', paymentAttempt: over, ...about }, checkAt: null }
  // A bank can take two weeks.
  if (found.state === 'processing') return { data: { payment: 'processing', ...about }, checkAt: Date.now() + DAY }
  if (found.state !== 'paid') return { data: {}, checkAt: null }
  const { units, currency, at } = found
  // What the key may not read stays as we knew it.
  const refunded = found.refunded ?? toUnits(doc.paymentRefunded ?? 0, currency)
  const dispute = found.dispute === 'unknown' ? { disputed: 'open', disputeLost: 'lost' }[doc.payment as string] : found.dispute
  const payment: PaymentState = dispute === 'lost' ? 'disputeLost' : dispute ? 'disputed' : refunded >= units && units > 0 ? 'refunded' : refunded ? 'partlyRefunded' : 'paid'
  const paymentProblem = troubleOf({ ...doc.paymentProblem, refund: troubleWith(found, doc.paymentProblem?.refund, toUnits(doc.paymentRefunded ?? 0, currency)) })
  return {
    data: { payment, paymentProblem, paymentAttempt: over, ...about, paymentAmount: fromUnits(units, currency), paymentCurrency: currency, paymentRefunded: refunded ? fromUnits(refunded, currency) : null, paidAt: doc.paidAt ?? at ?? inTime(Date.now()) },
    checkAt: null,
  }
}
/** Databases give the keys of JSON back in their own order. */
const same = (one: unknown, other: unknown) => stableStringify(one ?? null) === stableStringify(other ?? null)
const differs = (doc: PaymentDoc, data: Partial<PaymentDoc>) => Object.entries(data).some(([key, value]) => {
  const before = doc[key as keyof PaymentDoc]
  return key === 'paidAt' ? Date.parse(String(before)) !== Date.parse(String(value)) : key === 'paymentAttempt' ? Boolean((before as Attempt).over) !== Boolean((value as Attempt).over) : !same(before, value)
})

/** Does the next thing that follows from how a payment stands. Undefined when there is nothing left to do. */
async function follow(context: FormsContext, payload: Payload, doc: PaymentDoc): Promise<Id[] | undefined> {
  const { id, form, booking, payment, paymentHold: hold, paymentAttempt, paymentProblem: problem } = doc
  // They paid twice, and got the payment back that we show. From now on the other one counts.
  if (payment === 'refunded' && problem?.kind === 'twice' && problem.session) {
    await change(context, payload, doc, { paymentAttempt: { ...paymentAttempt!, session: problem.session, over: false }, paymentProblem: troubleOf({ refund: problem.secondRefund }) })
    return []
  }
  if (hold === 'held' && (payment === 'unpaid' || payment === 'failed') && paymentAttempt?.over) {
    // Nobody can pay for this place anymore, so someone else may have it.
    if (booking || await isLimited(context, payload, form)) await book(context, payload, doc, 'canceled', { from: 'held', to: 'ended' })
    else await change(context, payload, doc, { paymentHold: 'ended' })
    return []
  }
  if (hold === 'held' && !isOwed(payment)) { await change(context, payload, doc, { paymentHold: null }); return [] }
  if (hold === 'ended' && !isOwed(payment)) {
    if (!isPaid(payment)) { await change(context, payload, doc, { paymentHold: null }); return [] }
    const result = await retake(context, payload, doc, null)
    if (result !== 'full') return result ?? []
    // Asking for a place has changed the response as well.
    const now = await read(context, payload, id)
    if (now?.paymentHold === 'ended' && isPaid(now.payment) && await change(context, payload, now, { paymentHold: null }))
      payload.logger.warn({ msg: `[payload-forms] response ${id} is paid, but has no place: it went to someone else before that, or others already wait for it. Give it a place, or refund the payment.` })
    return []
  }
  if (!isPaid(payment)) return
  const { now, later } = dueNow(doc.later ?? [], doc)
  if (!now.length) return
  const accepted: Partial<PaymentDoc> = { state: 'accepted', turn: newId(), todo: { files: [], followUps: now }, later: later.length ? later : null }
  if (!(await change(context, payload, doc, accepted))) return []
  const done = await complete(context, payload, { ...doc, ...accepted })
  return 'ready' in done ? done.ready : []
}

/** Gets a place back that was let go. */
async function retake(context: FormsContext, payload: Payload, doc: PaymentDoc, to: Hold | null): Promise<'full' | Id[] | undefined> {
  // The team put it in the trash, so it gets no place by itself. Someone has to look at the money.
  if (doc.deletedAt) return 'full'
  if (!doc.booking) {
    if (!(await isLimited(context, payload, doc.form))) { await change(context, payload, doc, { paymentHold: to }); return [] }
    // The form can be full since then, so it has to ask like everyone else.
    await change(context, payload, doc, { booking: 'canceled' })
    return []
  }
  const result = await book(context, payload, doc, 'confirmed', { from: 'ended', to })
  return result.ok ? result.ready : result.error === 'full' ? 'full' : undefined
}

/**
 * Goes on with a page we made but no longer know of, for example because someone
 * put back an older copy of the response. Without this, money could arrive that
 * nobody sees. Says whether the response changed.
 */
async function adopt(context: FormsContext, payload: Payload, doc: PaymentDoc, { session, number }: PaymentPage): Promise<boolean> {
  const attempt = doc.paymentAttempt ?? { number: 0, page: formPage(context, payload, doc.form) ?? '', units: toUnits(doc.paymentAmount ?? 0, doc.paymentCurrency ?? ''), until: 0 }
  const connection = await keysFor(context, payload, doc)
  const found = await connection?.look(session)
  if (!connection || !found || found.state === 'unknown' || found.state === 'open') return false
  const mine = { ...attempt, number: Math.max(attempt.number, number ?? 0), session, over: false }
  if (found.state === 'expired' || found.state === 'failed') {
    // An earlier page that came to nothing, as it should. It only counts if we don't know of a later one.
    return !attempt.session && (number ?? 0) >= attempt.number && change(context, payload, doc, { paymentAttempt: mine })
  }
  // What is stored is about the other page, so that one has to be out of the way first.
  const other = attempt.session && (isPaid(doc.payment) || !attempt.over) ? await connection.close(attempt.session) : undefined
  if (other?.state === 'paid' || other?.state === 'processing') {
    // Once one of them is given back in full, it's settled.
    const { refund, secondRefund } = doc.paymentProblem ?? {}
    const twice: PaymentTrouble | undefined = found.state !== 'paid' || (found.refunded ?? 0) < found.units
      ? { kind: 'twice', session, ...(found.reference && { reference: found.reference }), ...(found.link && { link: found.link }), ...(found.state === 'paid' && { amount: fromUnits(found.units, found.currency), currency: found.currency }), ...(found.state === 'paid' && { secondRefund: troubleWith(found, secondRefund) }) } : undefined
    const paymentProblem = troubleOf({ ...twice, refund })
    if (same(doc.paymentProblem, paymentProblem)) return false
    if (!(await change(context, payload, doc, { paymentProblem }))) return false
    if (found.state === 'paid') sayRefund(payload, doc.id, found, twice?.secondRefund, secondRefund)
    // If they refunded one already, and it failed, they have just heard what to do.
    if (twice && !(twice.secondRefund && !twice.secondRefund.past) && !same({ ...doc.paymentProblem, refund: undefined, secondRefund: undefined }, { ...twice, secondRefund: undefined })) payload.logger.error({ msg: `[payload-forms] response ${doc.id} was paid twice. Refund one of the two payments in Stripe: ${doc.paymentReference ?? attempt.session} or ${found.reference ?? session}.` })
    return true
  }
  return change(context, payload, doc, { paymentAttempt: mine, paymentProblem: null })
}

export interface Settled { /** Follow-ups that can run now. */ ready: Id[]; /** The service said something new that it should have told us before. */ news: boolean }
/**
 * Asks the payment service how a payment stands, stores it, and does what
 * follows. May run any number of times, also on several servers at once. If it
 * stops halfway, `paymentCheckAt` stays, and the next one does the rest. `page`
 * is the one that made us look, if any.
 */
export async function settlePayment(context: FormsContext, payload: Payload, id: Id, page?: PaymentPage): Promise<Settled | undefined> {
  const ready: Id[] = []
  const end = Date.now() + PATIENCE
  let news = false
  let checkAt: number | null = null
  /** What we have looked at, and what is stored of it. If that changes, we look again. */
  let seen: string | undefined
  const about = ({ payment, paymentAttempt }: Partial<PaymentDoc>) => JSON.stringify([payment, paymentAttempt?.number, paymentAttempt?.session, Boolean(paymentAttempt?.over)])
  for (let tries = 0; tries === 0 || Date.now() < end; tries++) {
    const doc = await read(context, payload, id)
    if (!doc?.payment || (!doc.paymentAttempt && !page) || doc.state === 'cancelled') return
    if (doc.state) {
      ready.push(...await free(context, payload, doc))
      await pause(tries)
      continue
    }
    if (page && page.session !== doc.paymentAttempt?.session) {
      if (await adopt(context, payload, doc, page)) continue
      // Someone else can have changed it at the same moment.
      const now = await read(context, payload, id)
      if (now && now.paymentRevision !== doc.paymentRevision) { await pause(tries); continue }
      page = undefined
      if (!doc.paymentAttempt) return
    }
    if (seen !== about(doc)) {
      const found = await look(context, payload, doc)
      const { data, checkAt: next } = decide(doc, found)
      if (differs(doc, data)) {
        // Until everything that follows is done, someone else has to look again.
        if (!(await change(context, payload, doc, { ...data, paymentCheckAt: inTime(Date.now() + GRACE) }))) { await pause(tries); continue }
        if (found?.state === 'paid') sayRefund(payload, id, found, data.paymentProblem?.refund, doc.paymentProblem?.refund)
        news ||= found !== undefined && found !== GONE && found.state !== 'expired'
        checkAt = next
        seen = about({ ...doc, ...data })
        continue
      }
      checkAt = next
      seen = about(doc)
    }
    const done = await follow(context, payload, doc)
    if (done) { ready.push(...done); continue }
    const wanted = checkAt === null ? null : inTime(checkAt)
    // If someone changed it since, they see to this.
    if (same(doc.paymentCheckAt ? inTime(Date.parse(doc.paymentCheckAt)) : null, wanted) || await change(context, payload, doc, { paymentCheckAt: wanted })) return { ready, news }
    seen = undefined
    await pause(tries)
  }
  throw new Error(`The payment of response ${id} is being changed by too many at the same moment.`)
}

/* Paying */

/** How a payment stands, for whoever sent the form. Nothing here comes from the answers but the amount. */
export interface PaymentStatus {
  state: 'unpaid' | 'processing' | 'paid' | 'failed' | 'refunded' | 'waiting'
  amount: number
  currency: string
  /** No real money moves. */
  test: boolean
  /** The payment page, if they can pay there now. */
  url?: string
  /** Until when their place is kept, in ISO. */
  heldUntil?: string
  /** `full` when it's too late to pay for a place, `missing` when they paid and have none. */
  place?: 'full' | 'missing'
  /** They can't start to pay anymore, because the form is closed or the team canceled their place. */
  closed?: true
  /** Stripe doesn't take an amount as small as this one. */
  tooSmall?: true
}
function statusOf(doc: PaymentDoc): PaymentStatus {
  const { payment, booking, paymentHold, paymentAttempt } = doc
  const state = payment === 'refunded' || payment === 'disputeLost' ? 'refunded' as const : isPaid(payment) ? 'paid' as const : booking === 'waiting' ? 'waiting' as const : payment as 'unpaid' | 'processing' | 'failed'
  return {
    state, amount: doc.paymentAmount ?? 0, currency: doc.paymentCurrency ?? '', test: Boolean(doc.paymentTest),
    ...(state === 'unpaid' && booking === 'confirmed' && paymentHold === 'held' && paymentAttempt && !paymentAttempt.over && { heldUntil: inTime(paymentAttempt.until) }),
    ...(state === 'paid' && booking === 'canceled' && !paymentHold && { place: 'missing' as const }),
    ...((state === 'unpaid' || state === 'failed') && booking === 'canceled' && !paymentHold && { closed: true as const }),
  }
}
export async function paymentStatus(context: FormsContext, payload: Payload, id: Id): Promise<PaymentStatus | undefined> {
  const doc = await read(context, payload, id)
  return doc?.payment && !['cancelled', 'open', 'free'].includes(doc.state ?? '') ? statusOf(doc) : undefined
}

/** Asks for the payment page of the current attempt. The same request always gives the same page. */
async function createPage(context: FormsContext, payload: Payload, doc: PaymentDoc) {
  const connection = await keysFor(context, payload, doc)
  if (!connection) throw new Error(`There are no keys for the payment of response ${doc.id}.`)
  const { number, page, units, until } = doc.paymentAttempt!
  // Nobody signed in. It only reads what this response belongs to.
  const version = await payload.findByID({ collection: context.slugs.versions, id: doc.version, depth: 0, overrideAccess: true }) as unknown as { definition: FormDefinition }
  const { payment } = version.definition
  const locale = doc.locale ?? undefined
  const { localization } = payload.config
  const email = payment?.email !== undefined && !isEncrypted(doc.answers) && isRecord(doc.answers) ? own(doc.answers as Answers, payment.email) : undefined
  const token = tokenOf(payload, doc)
  const made = await connection.create({
    response: String(doc.id), form: String(doc.form), site: siteOf(payload), key: `payload-forms-${doc.id}-${number}`, number, units, currency: doc.paymentCurrency!,
    description: resolveText(payment?.description, locale, localization ? localization.defaultLocale : undefined).trim().slice(0, 250) || 'Payment',
    ...(typeof email === 'string' && { email }), locale, donation: payment?.donation, expiresAt: until, success: backTo(page, token, true), cancel: backTo(page, token),
  })
  // From the next visitor on, the form is closed.
  if ('refused' in made && made.refused === 'key') {
    checked.delete(connection)
    await checkKey(payload, doc.paymentAccount!, connection, true)
  }
  return made
}

/** Begins a new attempt, with a new key at the service. How long a place can be kept is up to the form as it is now. */
async function startOver(context: FormsContext, payload: Payload, doc: PaymentDoc, { number, page, units }: Attempt): Promise<boolean> {
  const latest = await latestVersion(context, payload, doc.form)
  const until = untilOf(latest?.definition ?? { pages: [] })
  return change(context, payload, doc, { payment: 'unpaid', paymentAttempt: { number: number + 1, page, units, at: Date.now(), until }, paymentCheckAt: inTime(until + GRACE) })
}

export interface Startable {
  /** Whether the form still takes responses. A page that is open can be used either way. */
  mayStart: boolean
  /** The form is open, but the site can't take payments or look up its choices, or this visitor may not answer it, right now. They get no new page either, but what they were promised stays. */
  paused?: boolean
  /** What the form offers now. Nobody starts to pay for a course that is no longer offered. */
  offers?: Offers
}
const isOffered = ({ takes }: PaymentDoc, offers: Offers | undefined): boolean => {
  const open = new Set([...offers?.picks.values() ?? []].flatMap(({ pools }) => pools))
  return Object.values(takes?.picks ?? {}).flat().every((pool) => open.has(pool))
}
/** Gives the address where someone pays for their response. Asked twice, also at the same moment, it is the same one. */
export async function pay(context: FormsContext, payload: Payload, id: Id, { mayStart: isOpen, paused, offers }: Startable): Promise<PaymentStatus | undefined> {
  const end = Date.now() + PATIENCE * 2
  let again = false
  for (let tries = 0; tries === 0 || Date.now() < end; tries++) {
    const doc = await read(context, payload, id)
    if (!doc?.payment || !doc.paymentAttempt || doc.state === 'cancelled') return
    if (doc.state) { await deliverAll(context, payload, await free(context, payload, doc)); await pause(tries); continue }
    const status = statusOf(doc)
    // The team put it in the trash. If they take it out again, it can be paid.
    if (doc.deletedAt) return { ...status, closed: true }
    if (status.closed || (status.state !== 'unpaid' && status.state !== 'failed')) return status
    const attempt = doc.paymentAttempt
    // Without a hold, the place is theirs already, such as when the team gave it to someone who waited.
    const mayStart = isOpen && (!doc.paymentHold || isOffered(doc, offers))
    // If the deletion goes through, there is nothing left to pay for in a moment.
    if (Date.now() - (attempt.leaving ?? 0) < LEAVING) { await pause(tries); continue }
    // They hear that they can try again later, like when the service can't be reached.
    if (paused && (attempt.over || !attempt.session)) throw new Error('No new payment page for now: either the site can’t take payments, the choices of the form can’t be looked up, or `access.respond` refuses this visitor.')
    if (attempt.over || !attempt.number) {
      if (!mayStart) return { ...status, closed: true }
      // Written down before anything is asked for. Who comes at the same moment goes on with this one.
      await startOver(context, payload, doc, attempt)
      continue
    }
    if (attempt.session) {
      const found = await look(context, payload, doc)
      if (found?.state === 'open') return { ...status, url: found.url }
      await deliverAll(context, payload, (await settlePayment(context, payload, id))?.ready ?? [])
      continue
    }
    // An attempt without a page would get a new one, also after Stripe refused the one before.
    if (!mayStart) {
      if (!(await change(context, payload, doc, { paymentAttempt: { ...attempt, over: true }, paymentCheckAt: inTime(Date.now()) }))) { await pause(tries); continue }
      await deliverAll(context, payload, (await settlePayment(context, payload, id))?.ready ?? [])
      return { ...status, closed: true }
    }
    if (doc.paymentHold === 'ended') {
      const place = await retake(context, payload, doc, 'held')
      if (place !== 'full') { if (!place) await pause(tries); continue }
      const now = await read(context, payload, id)
      if (now && now.paymentHold === 'ended' && same(now.paymentAttempt, attempt)) await change(context, payload, now, { paymentAttempt: { ...attempt, over: true }, paymentCheckAt: null })
      return { ...status, place: 'full' }
    }
    // If an earlier try made a page after all, it has closed by now, and nobody ever got its address.
    if (Date.now() >= attempt.until) { await change(context, payload, doc, { paymentAttempt: { ...attempt, over: true } }); continue }
    const page = await createPage(context, payload, doc)
    if ('refused' in page) {
      const { refused, problem } = page
      if (refused === 'amount') {
        // Nobody can pay this, so the place is free again.
        if (!(await change(context, payload, doc, { paymentAttempt: { ...attempt, over: true }, paymentCheckAt: inTime(Date.now()) }))) { await pause(tries); continue }
        await noteTooSmall(context, payload, doc)
        await deliverAll(context, payload, (await settlePayment(context, payload, id))?.ready ?? [])
        const now = await paymentStatus(context, payload, id)
        return now && { ...now, tooSmall: true }
      }
      // That request will never get another answer, so the next one is a new one. A page nobody has the address of does no harm.
      if (!(await startOver(context, payload, doc, attempt))) { await pause(tries); continue }
      if (again && refused === 'time') throw new Error(`${problem.message} Check the clock of this server.`)
      if (again || (refused !== 'time' && refused !== 'service')) throw problem
      again = true
      continue
    }
    if (await change(context, payload, doc, { paymentAttempt: { ...attempt, session: page.id } })) return { ...status, url: page.url }
    await pause(tries)
  }
  throw new Error(`The payment of response ${id} is being changed by too many at the same moment.`)
}

/** For someone who says that they paid, while no webhook does: asks the payment service, and stores what it says. */
export async function checkPayment(context: FormsContext, payload: Payload, id: Id): Promise<PaymentStatus | undefined> {
  const status = await paymentStatus(context, payload, id)
  if (status?.state !== 'unpaid') return status
  const settled = await settlePayment(context, payload, id)
  if (settled?.news) warnLate(payload, id)
  await deliverAll(context, payload, settled?.ready ?? [])
  return paymentStatus(context, payload, id)
}

/** Closes the payment page, so that nobody can pay for this anymore. Afterwards the payment says how it ended: they may just have paid. */
export async function stopPaying(context: FormsContext, payload: Payload, id: Id): Promise<PaymentStatus | undefined> {
  for (let tries = 0; tries < 20; tries++) {
    const doc = await read(context, payload, id)
    if (!doc?.payment || !doc.paymentAttempt || doc.state === 'cancelled') return
    if (doc.state) { await deliverAll(context, payload, await free(context, payload, doc)); await pause(tries); continue }
    const { session, over } = doc.paymentAttempt
    if (isOwed(doc.payment) && !over) {
      if (session) await (await connectionOf(context, payload, doc))?.close(session)
      else if (!(await change(context, payload, doc, { paymentAttempt: { ...doc.paymentAttempt, over: true }, paymentCheckAt: inTime(Date.now() + GRACE) }))) { await pause(tries); continue }
    }
    await deliverAll(context, payload, (await settlePayment(context, payload, id))?.ready ?? [])
    return paymentStatus(context, payload, id)
  }
  throw new Error(`The payment of response ${id} is being changed by too many at the same moment.`)
}

const warnLate = (payload: Payload, id: Id) => payload.logger.warn({ msg: `[payload-forms] the payment of response ${id} changed, and no webhook said so in time. Check the webhook endpoint in Stripe.` })
async function deliverAll(context: FormsContext, payload: Payload, ready: readonly Id[]) {
  for (const id of ready) await deliver(context, payload, id)
}

/** For emails: the amount as people read it, and where they pay or see how it stands. */
export function paymentInWords(context: FormsContext, payload: Payload, doc: Pick<PaymentDoc, 'id' | 'form' | 'payment' | 'paymentAmount' | 'paymentCurrency' | 'paymentAttempt'>, locale?: string): { amount: string; link?: string } | undefined {
  if (!doc.payment || !doc.paymentAttempt) return
  // Not the page they sent it from: that is what a visitor says.
  const page = formPage(context, payload, doc.form)
  return { amount: formatMoney(doc.paymentAmount ?? 0, doc.paymentCurrency ?? '', locale), ...(page && { link: backTo(page, tokenOf(payload, doc)) }) }
}

/** Where someone pays for their response, for the team to pass on. `nowhere` when the site doesn't say where its forms are. */
export async function payingLink(context: FormsContext, payload: Payload, id: Id): Promise<{ link: string } | 'nowhere' | undefined> {
  const doc = await read(context, payload, id)
  if (!doc?.payment || !doc.paymentAttempt) return
  const page = formPage(context, payload, doc.form)
  return page ? { link: backTo(page, tokenOf(payload, doc)) } : 'nowhere'
}

/** For actions. */
export const sayPayment = (doc: PaymentDoc): { payment?: ResponsePayment } => (doc.payment ? {
  payment: {
    state: doc.payment, amount: doc.paymentAmount ?? 0, currency: doc.paymentCurrency ?? '', test: Boolean(doc.paymentTest),
    ...(doc.paymentRefunded && { refunded: doc.paymentRefunded }), ...(doc.paymentReference && { reference: doc.paymentReference }), ...(doc.paidAt && { paidAt: doc.paidAt }),
  },
} : {})

/* Looking after them */

/** Asks about payments that should have ended by now, for when the service couldn't tell us. */
export async function settleOverdue(context: FormsContext, payload: Payload, { forms, limit = 20 }: { forms?: Id[]; limit?: number } = {}): Promise<Id[]> {
  const { slugs, options } = context
  if (!options.payments) return []
  const { docs } = await payload.find({
    collection: slugs.responses, depth: 0, limit, pagination: false, sort: 'paymentCheckAt', overrideAccess: true, select: {}, trash: true,
    where: { and: [{ paymentCheckAt: { less_than_equal: inTime(Date.now()) } }, ...(forms ? [{ form: { in: forms } }] : [])] },
  })
  const ready: Id[] = []
  for (const { id } of docs as { id: Id }[]) {
    try {
      const settled = await settlePayment(context, payload, id)
      ready.push(...settled?.ready ?? [])
      if (settled?.news) warnLate(payload, id)
    } catch (error) {
      payload.logger.error({ msg: `[payload-forms] could not look after the payment of response ${id}: ${safeMessage(error)}` })
      // So that one that never works doesn't keep the others waiting.
      await updateIf(payload, slugs.responses, { and: [{ id: { equals: id } }, { paymentCheckAt: { less_than_equal: inTime(Date.now()) } }] }, { paymentCheckAt: inTime(Date.now() + 60 * MINUTE) }).catch(() => false)
    }
  }
  return ready
}

/** Whether an account may say something about a response. One business must never touch what belongs to another. */
export async function belongsTo(context: FormsContext, payload: Payload, id: string, account: string): Promise<boolean> {
  const doc = ID.test(id) ? await read(context, payload, id) : null
  if (doc && !doc.payment) payload.logger.error({ msg: `[payload-forms] the payment service told us about response ${id}, but nothing about a payment is stored there. Look it up in Stripe by that id.` })
  return Boolean(doc?.payment) && doc!.paymentAccount === account
}

/**
 * Someone paid for a response that is gone. That shouldn't happen, because a
 * deletion closes the payment page first, but money must never arrive unseen.
 * So the form gets a response with nothing but the payment, for the team to
 * refund. It has the id of the one before, so there is never more than one.
 */
export async function keepOrphan(context: FormsContext, payload: Payload, connection: PaymentAccount, account: string, page: PaymentPage): Promise<void> {
  const { slugs, options } = context
  if (!page.form || !ID.test(page.response) || await read(context, payload, page.response)) return
  // Only the site that made the page knows whether its response should be there.
  if (page.site !== siteOf(payload) || await hasNote(payload, slugs.locks, DELETED + page.session)) return
  const found = await connection.look(page.session)
  if (found.state !== 'paid' || (found.refunded ?? 0) >= found.units) return
  const what = `${formatMoney(fromUnits(found.units, found.currency), found.currency)} was paid for response ${page.response} to form ${page.form}, which has been deleted. Refund the payment in Stripe if they should have it back: ${found.link ?? page.session}`
  const id = toId(context, payload, page.form)
  const form = id === undefined ? null : await payload.findByID({ collection: slugs.forms, id, draft: false, depth: 0, disableErrors: true, overrideAccess: true }) as unknown as { id: Id; title: string } | null
  const latest = form && await latestVersion(context, payload, form.id)
  // Someone else's account must not be able to put something into this form.
  if (!latest || await options.payments!.accountOf({ payload, form: { id: form.id, title: form.title, doc: form } }).catch(() => undefined) !== account) {
    payload.logger.error({ msg: `[payload-forms] ${what}` })
    return
  }
  const attempt: Attempt = { number: page.number ?? 1, page: formPage(context, payload, form.id) ?? '', units: found.units, until: 0, session: page.session }
  const { data } = decide({ paymentAttempt: attempt } as PaymentDoc, found)
  try {
    await payload.create({
      collection: slugs.responses, depth: 0, overrideAccess: true, ...alone(payload),
      data: {
        id: page.response, form: form.id, version: latest.id, answers: {}, key: `payment-${page.session}`, digest: '', status: 'new', restricted: [],
        ...data, paymentProblem: { ...data.paymentProblem, kind: 'deleted' }, paymentTest: connection.test, paymentAccount: account, paymentRevision: 0,
        // Whoever has the place now keeps it.
        ...(canBeFull(latest.definition) && { booking: 'canceled' }),
      } as never,
    })
  } catch (error) {
    // The same event came twice at the same moment.
    if (await read(context, payload, page.response)) return
    payload.logger.error({ msg: `[payload-forms] ${what}` })
    throw error
  }
  payload.logger.error({ msg: `[payload-forms] ${what}` })
  sayRefund(payload, page.response, found, data.paymentProblem?.refund, undefined)
}

const refusedKey = (account: string) => `webhook:${account}`
/**
 * Messages come in that we can't accept, most likely because of a wrong webhook
 * secret. The team sees that in the builder. What such a message says proves
 * nothing, but the tasks can ask Stripe sooner than they would have.
 */
export async function noteRefused(context: FormsContext, payload: Payload, account: string, claimed?: PaymentPage): Promise<void> {
  const doc = claimed && ID.test(claimed.response) ? await read(context, payload, claimed.response) : null
  // Anyone can send something here, but only Stripe and whoever pays know the page.
  if (claimed && !(doc && doc.paymentAccount === account && isOwed(doc.payment) && !doc.paymentAttempt?.over && doc.paymentAttempt?.session === claimed.session)) return
  await claim(payload, context.slugs.locks, refusedKey(account))
  if (doc && Date.parse(doc.paymentCheckAt ?? '') > Date.now()) await change(context, payload, doc, { paymentCheckAt: inTime(Date.now()) })
}
export const clearRefused = ({ slugs }: FormsContext, payload: Payload, account: string) => release(payload, slugs.locks, { key: refusedKey(account) })

/** Goes away with the next version of the form, or a day after the last time it happened. */
const smallKey = (form: Id, version: Id) => `small:${form}:${version}`
/**
 * The smallest amount depends on the currency of the Stripe account, which
 * Stripe doesn't tell, and on the rates of the day. So only Stripe can say it.
 */
async function noteTooSmall({ slugs }: FormsContext, payload: Payload, { id, form, version, paymentAmount, paymentCurrency }: PaymentDoc): Promise<void> {
  payload.logger.error({ msg: `[payload-forms] response ${id} to form ${form} can’t be paid, because Stripe doesn’t take an amount as small as ${formatMoney(paymentAmount ?? 0, paymentCurrency ?? '')} on this account. Set a higher price, or a higher smallest amount.` })
  await claim(payload, slugs.locks, smallKey(form, version))
}

/** What someone should look into, in English, for the builder. */
export async function warningsFor(context: FormsContext, payload: Payload, form: Id, { account, connection }: { account: string; connection: PaymentAccount }): Promise<string[]> {
  const { slugs } = context
  const latest = await latestVersion(context, payload, form)
  const lacks = checked.get(connection)?.found?.lacks ?? []
  return [
    ...(await hasNote(payload, slugs.locks, refusedKey(account)) ? ['Stripe’s messages about payments reach this site, but it can’t accept them. Payments show up late until that is fixed. Ask your developer to check the webhook secret and the format of the webhook.'] : []),
    ...(lacks.length ? [`This site can’t see everything about its payments in Stripe, so refunds, disputes or failed payments can be missing in the responses. Ask your developer to give the key these permissions: ${lacks.join(', ')}.`] : []),
    ...(latest && await hasNote(payload, slugs.locks, smallKey(form, latest.id)) ? ['Someone couldn’t pay, because Stripe doesn’t take an amount this small. Set a higher price here, or a higher smallest amount in the question, and publish the form.'] : []),
  ]
}

/** Lets the next tasks close the payment page of a response that someone puts in the trash, and give its place back. */
export const stopInTrash = ({ slugs }: FormsContext): CollectionAfterChangeHook => async ({ doc, previousDoc, operation, req }) => {
  if (operation === 'update' && doc.deletedAt && !previousDoc?.deletedAt)
    await updateIf(req.payload, slugs.responses, { and: [{ id: { equals: doc.id } }, { payment: { in: ['unpaid', 'failed'] } }, { paymentCheckAt: { greater_than: inTime(Date.now()) } }] }, { paymentCheckAt: inTime(Date.now()) }, req)
}

/** Nobody may pay for a response that is gone, and money that is on its way needs one to belong to. */
export const keepWhilePaying = (context: FormsContext): CollectionBeforeDeleteHook => async ({ id, req }) => {
  const { payload } = req
  const refuse = (message: string, status = 409) => new APIError(message, status, null, true)
  const busy = 'Someone is paying for this response right now. Try again in a moment.'
  const onItsWay = () => refuse('A payment for this response is on its way. Delete it once the payment has arrived or failed.')
  for (let tries = 0; tries < 20; tries++) {
    const doc = await read(context, payload, id)
    if (!doc?.payment) return
    if (!isOwed(doc.payment)) {
      // So that it doesn't come back when Stripe sends an old event again: see `keepOrphan`.
      if (doc.paymentAttempt?.session) await leaveNote(payload, context.slugs.locks, DELETED + doc.paymentAttempt.session, AGAIN_DAYS, req)
      return
    }
    const { paymentAttempt: attempt, paymentRevision } = doc
    if (attempt?.session && (!attempt.over || doc.payment === 'processing')) {
      const connection = await keysFor(context, payload, doc)
      let found: PaymentLook | undefined
      try {
        found = await connection?.close(attempt.session)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not close the payment page of response ${id}: ${safeMessage(error)}` })
        throw refuse('The payment page of this response couldn’t be closed, so someone could still pay there. Try again.', 503)
      }
      if (found?.state === 'processing') throw onItsWay()
      if (found?.state === 'paid') throw refuse('This response was paid a moment ago. Reload the page to see it.')
      // Without the keys nobody would hear of the money either. That only matters when it is real.
      if (!found || found.state === 'unknown') {
        if (doc.payment === 'processing' && !doc.paymentTest) throw onItsWay()
        // The page may be open, or someone has paid there. For tests, that ends when it closes. Real payments have a
        // month in which the keys can be put right. After that, the answers matter more: the money is still in Stripe.
        if (doc.payment !== 'processing' && attempt.until + (doc.paymentTest ? 0 : 30 * DAY) > Date.now()) {
          payload.logger.error({ msg: `[payload-forms] response ${id} can’t be deleted, because the site has no working key for the payment account “${doc.paymentAccount}” to close its payment page ${attempt.session} with.` })
          throw refuse('This response can’t be deleted now: someone could still pay for it, and the site has no working Stripe key to stop that. Ask your developer to check the Stripe keys, then delete it again.')
        }
      }
    }
    // Whoever is asking for a new page at this moment has to look again, and waits until the response is gone.
    if (await updateIf(payload, context.slugs.responses, { and: [{ id: { equals: id } }, { paymentRevision: { equals: paymentRevision ?? 0 } }] }, {
      paymentRevision: (paymentRevision ?? 0) + 1, ...(attempt && { paymentAttempt: { ...attempt, over: true, leaving: Date.now() } }),
    }, req)) return
    // A transaction on MongoDB goes on seeing the response as it was. Only a new one can work: see `again.ts`.
    if (isMongo(payload) && await inTransaction(req)) throw sayConflict(busy)
    await pause(tries)
  }
  throw refuse(busy)
}
