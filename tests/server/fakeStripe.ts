import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Stripe } from 'stripe'

/*
 * Stands in for Stripe's API, written from its documentation: only what the
 * plugin uses, and strict about it. Where a run against the real one (Dec 23,
 * 2026) went another way, it does as Stripe did there. The SDK talks to it over
 * HTTP, and its own helper signs the events. The dev site uses it too, with a
 * page to pay on.
 */

type Params = Record<string, unknown>
interface Charge { id: string; object: 'charge'; created: number; disputed: boolean }
interface Intent { id: string; object: 'payment_intent'; status: string; metadata: Record<string, string>; latest_charge: Charge | null }
interface Refund { id: string; object: 'refund'; amount: number; status: string; failure_reason?: string; payment_intent: string }
interface Dispute { id: string; object: 'dispute'; status: string; payment_intent: string }
export interface Session {
  id: string; object: 'checkout.session'; status: 'open' | 'complete' | 'expired'; payment_status: 'paid' | 'unpaid'; url: string | null; expires_at: number
  amount_total: number; currency: string; metadata: Record<string, string>; payment_intent: string | null; params: Params
}
/** What a restricted key may not do. Without `checkout`, it can still read. */
type Permission = 'checkout' | 'payment_intents' | 'refunds' | 'disputes'
interface Account { /** Of the business. The smallest amount counts in this one. */ currency: string; denied: Set<Permission>; secretKey: string; webhookSecret: string; sessions: Map<string, Session>; intents: Map<string, Intent>; refunds: Refund[]; disputes: Dispute[]; keys: Map<string, { params: string; status: number; body: unknown }> }
export interface FakeEvent { type: string; body: string; signature: string; account: string }

const ZERO = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'].filter((code) => code !== 'ugx'))
/** The smallest amount in the currency of the account, and what one of each is worth in US dollars. */
const MIN: Record<string, number> = { usd: 0.5, eur: 0.5, gbp: 0.3, jpy: 50 }
const WORTH: Record<string, number> = { usd: 1, eur: 1.17, gbp: 1.34, jpy: 0.0064 }
/** `expires_at` has to be half an hour ahead, but Stripe lets a minute pass. */
const SLACK = 60
const id = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`

/** `a[b][0][c]=1` as nested objects. */
function parse(text: string): Params {
  const root: Params = {}
  for (const [name, value] of new URLSearchParams(text)) {
    const path = name.replaceAll(']', '').split('[')
    let at = root
    path.slice(0, -1).forEach((key) => { at = (at[key] ??= {}) as Params })
    at[path.at(-1)!] = value
  }
  return root
}

export async function fakeStripe({ port = 0 }: { port?: number } = {}) {
  const accounts = new Map<string, Account>()
  /** Keys that Stripe doesn't know, or no longer. */
  const refused = new Set<string>()
  const requests: { method: string; path: string; params: Params; key?: string }[] = []
  /** What goes wrong with the next requests: nothing, no answer at all, no answer although it was done, or an error on Stripe's end. */
  const trouble: ('drop' | 'dropAfter' | 'fail' | undefined)[] = []
  let listener: ((event: FakeEvent) => Promise<unknown>) | undefined
  let url = ''
  /** How far Stripe's clock is ahead of ours, in milliseconds. */
  let clock = 0
  const now = () => Math.floor((Date.now() + clock) / 1000)

  const accountOf = (secretKey: string): Account => {
    let account = accounts.get(secretKey)
    if (!account) accounts.set(secretKey, account = { currency: 'usd', denied: new Set(), secretKey, webhookSecret: `whsec_${secretKey}`, sessions: new Map(), intents: new Map(), refunds: [], disputes: [], keys: new Map() })
    return account
  }
  class Refused extends Error {
    readonly status: number
    readonly body: object
    constructor(status: number, body: object) { super('refused'); this.status = status; this.body = body }
  }
  const invalid = (message: string, more: object = {}) => new Refused(400, { type: 'invalid_request_error', message, ...more })
  const missing = (what: string) => new Refused(404, { type: 'invalid_request_error', code: 'resource_missing', message: `No such ${what}` })

  function create(account: Account, params: Params): Session {
    const known = ['mode', 'line_items', 'client_reference_id', 'metadata', 'payment_intent_data', 'customer_email', 'submit_type', 'locale', 'expires_at', 'success_url', 'cancel_url', 'adaptive_pricing', 'integration_identifier']
    const unknown = Object.keys(params).find((key) => !known.includes(key))
    if (unknown) throw invalid(`Received unknown parameter: ${unknown}`, { param: unknown, code: 'parameter_unknown' })
    if (params.mode !== 'payment') throw invalid('Only payments here')
    const item = (params.line_items as Params)['0'] as Params
    const price = item.price_data as Params
    const units = Number(price.unit_amount)
    const currency = String(price.currency)
    if (!/^[a-z]{3}$/.test(currency)) throw invalid('Invalid currency', { param: 'line_items[0][price_data][currency]' })
    if (!Number.isInteger(units) || units < 1) throw invalid('Invalid integer', { param: 'line_items[0][price_data][unit_amount]' })
    if ((currency === 'isk' || currency === 'ugx') && units % 100) throw invalid('No decimals in this currency')
    const worth = (code: string) => WORTH[code] ?? 1
    const amount = units / (ZERO.has(currency) ? 1 : 100)
    if (amount * worth(currency) < MIN[account.currency]! * worth(account.currency)) throw invalid('The total amount must convert to at least the minimum of your account', { code: 'amount_too_small' })
    if (units > 99_999_999 && !['idr', 'cop', 'inr'].includes(currency)) throw invalid('Amount too large', { code: 'amount_too_large' })
    if (!String((price.product_data as Params).name ?? '').trim()) throw invalid('A name is required')
    const expires = Number(params.expires_at)
    if (expires < now() + 1800 - SLACK || expires > now() + 86_400) throw invalid('The `expires_at` timestamp must be between 30 minutes and 24 hours from Checkout Session creation.', { param: null })
    if (params.customer_email !== undefined && !/^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(String(params.customer_email))) throw invalid('Invalid email address', { param: 'customer_email', code: 'email_invalid' })
    for (const key of ['success_url', 'cancel_url']) if (!URL.canParse(String(params[key]))) throw invalid('Not a valid URL', { param: key, code: 'url_invalid' })
    const session: Session = {
      id: id('cs_test'), object: 'checkout.session', status: 'open', payment_status: 'unpaid', url: null, expires_at: expires, amount_total: units, currency,
      metadata: (params.metadata ?? {}) as Record<string, string>, payment_intent: null, params,
    }
    session.url = `${url}/pay/${session.id}`
    account.sessions.set(session.id, session)
    return session
  }
  const say = (session: Session, expand = false, account?: Account) => {
    const { params: _, ...said } = session
    return { ...said, url: session.status === 'open' ? session.url : null, payment_intent: expand && session.payment_intent ? account!.intents.get(session.payment_intent) : session.payment_intent }
  }
  const sessionOf = (sessionId: string): [Account, Session] => {
    for (const account of accounts.values()) { const session = account.sessions.get(sessionId); if (session) return [account, session] }
    throw missing('checkout.session')
  }

  /** An event as Stripe sends it. Anything about the thing itself is how it was at that moment. */
  function eventFor(account: Account, type: string, object: object, { livemode = false, secret = account.webhookSecret, at = now() }: { livemode?: boolean; secret?: string; at?: number } = {}): FakeEvent {
    const body = JSON.stringify({ id: id('evt'), object: 'event', type, livemode, api_version: '2026-12-16.endive', created: at, data: { object } }, null, 2)
    return { type, body, signature: Stripe.webhooks.generateTestHeaderString({ payload: body, secret, timestamp: at }), account: account.secretKey }
  }
  const events: FakeEvent[] = []
  const emit = async (account: Account, type: string, object: object) => {
    const event = eventFor(account, type, object)
    events.push(event)
    await listener?.(event)
  }

  const fake = {
    get url() { return url },
    get clock() { return clock },
    set clock(ahead) { clock = ahead },
    requests, trouble, refused, events, eventFor, accountOf,
    /** Gets each event the moment it happens. Without one, they only pile up in `events`. */
    listen(next: typeof listener) { listener = next },
    session: (sessionId: string) => sessionOf(sessionId)[1],
    sessions: () => [...accounts.values()].flatMap(({ sessions }) => [...sessions.values()]),
    /** Someone pays. `later` when their bank needs days for it, `disputed` with the test card that is disputed at once. */
    async pay(sessionId: string, { later = false, disputed = false } = {}) {
      const [account, session] = sessionOf(sessionId)
      if (session.status !== 'open' || session.expires_at <= now()) throw new Error(`This page is ${session.status === 'open' ? 'expired' : session.status}.`)
      const charge: Charge = { id: id('ch'), object: 'charge', created: now(), disputed: false }
      const intent: Intent = { id: id('pi'), object: 'payment_intent', status: later ? 'processing' : 'succeeded', metadata: ((session.params.payment_intent_data as Params)?.metadata ?? {}) as Record<string, string>, latest_charge: charge }
      account.intents.set(intent.id, intent)
      Object.assign(session, { status: 'complete', payment_status: later ? 'unpaid' : 'paid', payment_intent: intent.id })
      // Stripe says that first.
      if (disputed) await fake.dispute(sessionId)
      await emit(account, 'checkout.session.completed', say(session))
      return intent.id
    },
    /** The bank has made up its mind. */
    async arrive(sessionId: string, works = true) {
      const [account, session] = sessionOf(sessionId)
      const intent = account.intents.get(session.payment_intent!)!
      intent.status = works ? 'succeeded' : 'requires_payment_method'
      if (works) session.payment_status = 'paid'
      await emit(account, works ? 'checkout.session.async_payment_succeeded' : 'checkout.session.async_payment_failed', say(session))
    },
    async expire(sessionId: string) {
      const [account, session] = sessionOf(sessionId)
      if (session.status !== 'open') throw invalid('Only Checkout Sessions with a status in ["open"] can be expired.')
      session.status = 'expired'
      await emit(account, 'checkout.session.expired', say(session))
      return session
    },
    async refund(sessionId: string, amount?: number, status = 'succeeded') {
      const [account, session] = sessionOf(sessionId)
      const refund: Refund = { id: id('re'), object: 'refund', amount: amount ?? session.amount_total, status, payment_intent: session.payment_intent! }
      account.refunds.push(refund)
      await emit(account, 'refund.created', refund)
      await emit(account, 'refund.updated', refund)
      return refund
    },
    /** Can happen minutes after it had succeeded. */
    async refundFails(refund: Refund) { const account = [...accounts.values()].find(({ refunds }) => refunds.includes(refund))!; refund.status = 'failed'; refund.failure_reason = 'expired_or_canceled_card'; await emit(account, 'refund.failed', refund) },
    async dispute(sessionId: string, status = 'needs_response') {
      const [account, session] = sessionOf(sessionId)
      const known = account.disputes.find(({ payment_intent }) => payment_intent === session.payment_intent)
      const dispute = known ?? { id: id('dp'), object: 'dispute' as const, status, payment_intent: session.payment_intent! }
      dispute.status = status
      if (!known) account.disputes.push(dispute)
      account.intents.get(session.payment_intent!)!.latest_charge!.disputed = true
      await emit(account, known ? 'charge.dispute.closed' : 'charge.dispute.created', dispute)
    },
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()) }),
  }

  async function answer(account: Account, method: string, path: string, params: Params): Promise<unknown> {
    const [, , kind, one] = path.split('/')
    const need = (permission: Permission) => {
      if (account.denied.has(permission)) throw new Refused(403, { type: 'invalid_request_error', message: `The provided key '${account.secretKey}' does not have the required permissions for this endpoint.` })
    }
    const list = <Item>(all: Item[], about = (item: Item) => (item as { payment_intent?: string | null }).payment_intent) =>
      ({ object: 'list', url: path, has_more: false, data: all.filter((item) => params.payment_intent === undefined || about(item) === params.payment_intent).slice(0, Number(params.limit ?? 10)) })
    if (kind === 'refunds' || kind === 'disputes' || kind === 'payment_intents') need(kind)
    // The latest first, as they document it.
    if (kind === 'refunds') return list([...account.refunds].reverse())
    if (kind === 'disputes') return list(account.disputes)
    if (kind === 'payment_intents' && !one) return list([...account.intents.values()], ({ id }) => id)
    if (kind === 'payment_intents') return account.intents.get(one!) ?? (() => { throw missing('payment_intent') })()
    if (kind === 'checkout' && one === 'sessions') {
      const [sessionId, action] = path.split('/').slice(4)
      if (method === 'POST') need('checkout')
      // What is behind a page needs its own permission.
      if (params.expand) { need('payment_intents'); need('refunds') }
      if (!sessionId && method === 'GET') { const found = list([...account.sessions.values()]); return { ...found, data: found.data.map((session) => say(session)) } }
      if (!sessionId) return say(create(account, params))
      const session = account.sessions.get(sessionId)
      if (!session) throw missing('checkout.session')
      if (session.status === 'open' && session.expires_at <= now()) session.status = 'expired'
      if (method === 'POST' && action === 'expire') return say(await fake.expire(sessionId))
      return say(session, Boolean(params.expand), account)
    }
    throw new Refused(404, { type: 'invalid_request_error', message: `Unrecognized request URL (${method}: ${path})` })
  }

  /** Not Stripe's page. It only lets you choose how a payment ends. */
  async function page(request: IncomingMessage, response: ServerResponse, sessionId: string, way: string | undefined) {
    const go = (to: string) => { response.writeHead(303, { location: to }).end() }
    const session = fake.session(sessionId)
    const [success, cancel] = [String(session.params.success_url), String(session.params.cancel_url)]
    if (request.method === 'POST') {
      if (way === 'pay') { await fake.pay(sessionId); return go(success) }
      if (way === 'later') { await fake.pay(sessionId, { later: true }); return go(success) }
      if (way === 'arrive' || way === 'refuse') { await fake.arrive(sessionId, way === 'arrive'); return go(success) }
      if (way === 'refund') { await fake.refund(sessionId, Math.round(session.amount_total / 2)); return go(`/pay/${sessionId}`) }
      if (way === 'refundFails') { await fake.refundFails(await fake.refund(sessionId)); return go(`/pay/${sessionId}`) }
      if (way === 'dispute') { await fake.dispute(sessionId); return go(`/pay/${sessionId}`) }
      if (way === 'expire') { await fake.expire(sessionId); return go(cancel) }
    }
    const digits = ZERO.has(session.currency) ? 0 : 2
    const amount = new Intl.NumberFormat('en', { style: 'currency', currency: session.currency }).format(session.amount_total / 10 ** digits)
    const name = ((((session.params.line_items as Params)['0'] as Params).price_data as Params).product_data as Params).name as string
    const safe = (text: unknown) => String(text).replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)
    const button = (action: string, label: string) => `<form method="post" action="/pay/${sessionId}/${action}"><button>${label}</button></form>`
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Stand-in for Stripe</title><style>body{font:16px system-ui;max-width:26rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem;margin:.3rem 0;width:100%}</style>
<h1>Stand-in for Stripe</h1><p>${safe(name)}</p><p><strong>${safe(amount)}</strong></p><p>${safe(session.params.customer_email ?? '')}</p><p>${session.status}</p>${session.status === 'open' ? button('pay', 'Pay') + button('later', 'Pay by bank, arrives later') + button('expire', 'Let the page expire') : session.status !== 'complete' ? '' : session.payment_status === 'unpaid' ? button('arrive', 'The money arrives') + button('refuse', 'The bank refuses') : button('refund', 'Give half of it back') + button('refundFails', 'Give it back, which fails later') + button('dispute', 'Ask the bank for it back')}<p><a href="${safe(cancel)}">Back</a></p>`)
  }

  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => void (async () => {
      const at = new URL(request.url!, 'http://fake')
      const send = (status: number, body: unknown, more: object = {}) => { response.writeHead(status, { 'content-type': 'application/json', 'request-id': id('req'), date: new Date(now() * 1000).toUTCString(), ...more }).end(JSON.stringify(body)) }
      try {
        const [, first, sessionId, way] = at.pathname.split('/')
        if (first === 'pay') return await page(request, response, sessionId!, way)
        const wrong = trouble.shift()
        if (wrong === 'drop') return void request.socket.destroy()
        const secretKey = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
        if (!secretKey || refused.has(secretKey) || secretKey.includes('wrong')) return send(401, { error: { type: 'invalid_request_error', message: `Invalid API Key provided: ${secretKey}` } })
        const account = accountOf(secretKey)
        const text = request.method === 'GET' ? at.search.slice(1) : Buffer.concat(chunks).toString()
        const params = parse(text)
        const key = request.headers['idempotency-key'] as string | undefined
        requests.push({ method: request.method!, path: at.pathname, params, ...(key && { key }) })
        const before = request.method === 'POST' && key ? account.keys.get(key) : undefined
        if (before && before.params !== text) return send(400, { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } })
        let result = before
        if (!result) {
          try {
            if (wrong === 'fail') throw new Refused(500, { type: 'api_error', message: 'Something went wrong on Stripe’s end' })
            result = { params: text, status: 200, body: await answer(account, request.method!, at.pathname, params) }
          } catch (error) {
            if (!(error instanceof Refused)) throw error
            result = { params: text, status: error.status, body: { error: error.body } }
          }
          // An error is kept as well, also one of Stripe's own. Only a key that may not do it never gets that far.
          if (key && result.status !== 403) account.keys.set(key, result)
        }
        if (wrong === 'dropAfter') return void request.socket.destroy()
        // Asking again with the same key would only give the same error.
        send(result.status, result.body, key && result.status === 500 ? { 'stripe-should-retry': 'false' } : before && { 'idempotent-replayed': 'true' })
      } catch (error) {
        send(500, { error: { type: 'api_error', message: String(error) } })
      }
    })())
  })
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return fake
}
export type FakeStripe = Awaited<ReturnType<typeof fakeStripe>>
