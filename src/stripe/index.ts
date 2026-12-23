import { Stripe } from 'stripe'
import type { Payload } from 'payload'
import { localesFor } from '../core/util.js'
import { PlainError } from '../server/log.js'
import type { FormInfo } from '../server/options.js'
import type { AccountProblem, FailedRefund, PaymentAccount, PaymentLook, PaymentPage, PaymentProvider, Refusal } from '../server/paymentProvider.js'

/*
 * Payments with Stripe's own payment page. This is the only file that loads
 * `stripe`, so sites without payments don't need the package.
 */

export interface StripeKeys {
  /** From an environment variable, best a restricted key (`rk_test_…`). It stays on the server. */
  secretKey?: string
  /** Of the webhook endpoint (`whsec_…`). Each endpoint has its own. */
  webhookSecret?: string
}
export interface StripePaymentsOptions extends StripeKeys {
  /** Real money. Without it, a live key counts as if there were none. */
  live?: boolean
  /**
   * For a site that several businesses share: the name of the account a form is
   * paid to, such as the id of its tenant. Letters, digits, `-` and `_`. It is
   * kept with each response, so don't give the same name to another business later.
   */
  account?: (args: { payload: Payload; form: FormInfo }) => string | number | undefined | null | Promise<string | number | undefined | null>
  /** The keys of an account. Read them from the environment or a secret store, never from the database. */
  keys?: (account: string, args: { payload: Payload }) => StripeKeys | undefined | Promise<StripeKeys | undefined>
  /** More places that visitors may come back to after paying, such as `https://www.example.com`, when your site isn't where Payload runs. A function can look up the domains of a tenant. */
  origins?: string[] | ((args: { payload: Payload; form: FormInfo }) => string[] | Promise<string[]>)
  /** For tests with a stand-in for Stripe. Never works with a live key. */
  apiURL?: string
}

/** What to choose for the webhook endpoint in Stripe. */
export const stripeEvents = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired',
  'refund.created', 'refund.updated', 'refund.failed', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed',
] as const

/** Of an account. Fits numbers, ObjectIDs and UUIDs. */
const NAME = /^[\w-]{1,64}$/
const RESPONSE = 'payload_forms_response'
const FORM = 'payload_forms_form'
const NUMBER = 'payload_forms_page'
const SITE = 'payload_forms_site'
const LOCALES = new Set(['bg', 'cs', 'da', 'de', 'el', 'en', 'en-GB', 'es', 'es-419', 'et', 'fi', 'fil', 'fr', 'fr-CA', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'ms', 'mt', 'nb', 'nl', 'pl', 'pt', 'pt-BR', 'ro', 'ru', 'sk', 'sl', 'sv', 'th', 'tr', 'vi', 'zh', 'zh-HK', 'zh-TW'])

/** Only what helps to find it in Stripe's log. The message can quote a key or an address. */
function plain(error: unknown): Error {
  if (error instanceof Stripe.errors.StripeError) {
    const { type, code, param, requestId } = error
    return new PlainError(`Stripe answered with ${[type, code, param && `for "${param}"`, requestId && `(${requestId})`].filter(Boolean).join(' ')}.`)
  }
  return error instanceof PlainError ? error : new PlainError('Stripe could not be reached.')
}
const attempt = async <Result>(work: () => Promise<Result>): Promise<Result> => { try { return await work() } catch (error) { throw plain(error) } }
/** Undefined when it isn't one of ours. */
const pageIn = ({ id, metadata }: { id?: string; metadata?: Record<string, string> | null }): PaymentPage | undefined => {
  const [response, number] = [metadata?.[RESPONSE], Number(metadata?.[NUMBER])]
  return id && response ? { response, session: id, ...(Number.isInteger(number) && { number }), form: metadata?.[FORM], site: metadata?.[SITE] } : undefined
}
/** What someone says an event is about. Anyone can write that, so it proves nothing. */
const claimIn = (body: Buffer): PaymentPage | undefined => {
  try {
    const { type, data } = JSON.parse(body.toString()) as Stripe.Event
    return type.startsWith('checkout.session.') ? pageIn(data.object as { id?: string; metadata?: Record<string, string> | null }) : undefined
  } catch { return undefined }
}
const idOf = (value: string | { id: string } | null | undefined) => (typeof value === 'string' ? value : value?.id)
/** Anything else about a card or a bank can be tried again on the page. These end it. */
const OVER = new Set(['requires_payment_method', 'canceled'])
/** Whether the key lacks a permission. Stripe says which one only in the message. */
const denied = (error: unknown) => error instanceof Stripe.errors.StripePermissionError
/** What the page may last, in milliseconds. */
const [SHORTEST, LONGEST] = [30 * 60_000, 1440 * 60_000]
/**
 * Why no page was made, or undefined when that isn't sure. An error about the
 * time names neither a code nor a parameter, so it goes by what Stripe's clock
 * said. Ours may be wrong.
 */
function refusalOf(error: unknown, expiresAt: number): Refusal['refused'] | undefined {
  if (error instanceof Stripe.errors.StripeAuthenticationError || denied(error)) return 'key'
  if (error instanceof Stripe.errors.StripeAPIError && (error.statusCode ?? 0) >= 500) return 'service'
  if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) return
  if (error.code === 'amount_too_small') return 'amount'
  const left = expiresAt - (Date.parse(error.headers?.date ?? '') || Date.now())
  return left < SHORTEST || left > LONGEST ? 'time' : 'other'
}
const LOST = new Set(['lost'])
const SETTLED = new Set(['won', 'warning_closed', 'prevented'])

function connect(secretKey: string, webhookSecret: string, test: boolean, apiURL: string | undefined): PaymentAccount {
  const at = apiURL ? new URL(apiURL) : undefined
  const stripe = new Stripe(secretKey, {
    maxNetworkRetries: 2, timeout: 10_000, telemetry: false, appInfo: { name: '@delmaredigital/payload-forms' },
    ...(at && { host: at.hostname, port: at.port || (at.protocol === 'http:' ? 80 : 443), protocol: at.protocol === 'http:' ? 'http' as const : 'https' as const }),
  })
  const link = (reference: string) => `https://dashboard.stripe.com/${test ? 'test/' : ''}payments/${reference}`

  const look = async (id: string): Promise<PaymentLook> => {
    let session: Stripe.Checkout.Session
    try {
      session = await stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge'] }).catch((error: unknown) => {
        // The page alone says whether it is paid. That matters most.
        if (denied(error)) return stripe.checkout.sessions.retrieve(id)
        throw error
      })
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing') return { state: 'unknown' }
      throw error
    }
    if (session.status === 'open' && session.url) return { state: 'open', url: session.url }
    if (session.status === 'expired') return { state: 'expired' }
    const intent = typeof session.payment_intent === 'object' ? session.payment_intent : undefined
    const reference = idOf(session.payment_intent)
    const about = reference ? { reference, link: link(reference) } : {}
    if (session.payment_status === 'unpaid') return { state: intent && OVER.has(intent.status) ? 'failed' : 'processing', ...about }
    const charge = typeof intent?.latest_charge === 'object' ? intent.latest_charge : undefined
    /** One by one, because a refund can still fail later. */
    const sumRefunds = async () => {
      let refunded = 0
      let most = 0
      const failedRefunds: FailedRefund[] = []
      // The latest comes first. A canceled one was their own choice.
      for await (const { id, status, amount, failure_reason: reason } of stripe.refunds.list({ payment_intent: reference!, limit: 100 })) {
        if (status === 'failed') failedRefunds.push({ id, units: amount, ...(reason && { reason }), again: most >= amount })
        else if (status !== 'canceled') { refunded += amount; most = Math.max(most, amount) }
      }
      return { refunded, failedRefunds }
    }
    const findDispute = async () => {
      let found: 'open' | 'lost' | undefined
      for await (const { status } of stripe.disputes.list({ payment_intent: reference!, limit: 100 })) {
        if (LOST.has(status)) found ??= 'lost'
        else if (!SETTLED.has(status)) found = 'open'
      }
      return found
    }
    /** It is paid, whatever else the key may not read. */
    const orElse = <Other>(other: Other) => (error: unknown): Other => { if (denied(error)) return other; throw error }
    const refunds = reference ? await sumRefunds().catch(orElse({ refunded: undefined })) : { refunded: 0 }
    const dispute = reference && (!charge || charge.disputed) ? await findDispute().catch(orElse('unknown' as const)) : undefined
    return {
      state: 'paid', ...about, units: session.amount_total ?? 0, currency: (session.currency ?? '').toUpperCase(), ...refunds, ...(dispute && { dispute }),
      ...(charge && { at: new Date(charge.created * 1000).toISOString() }),
    }
  }

  return {
    test,
    check: (thorough) => attempt(async () => {
      // Whoever waits for this wants to see a form.
      const quick = { maxNetworkRetries: 0, timeout: 5_000 }
      const first = { limit: 1 }
      const may = (work: Promise<unknown>) => work.then(() => true, (error: unknown) => { if (denied(error)) return false; throw error })
      try {
        const [pages, ...others] = await Promise.all([
          // There is no such page to close. A key that may not close any is refused before Stripe looks for it. Not every time, because it counts as an error in Stripe's log.
          may(thorough ? stripe.checkout.sessions.expire(`cs_${test ? 'test' : 'live'}_none`, {}, quick).catch((error: unknown) => { if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error }) : stripe.checkout.sessions.list(first, quick)),
          may(stripe.paymentIntents.list(first, quick)), may(stripe.refunds.list(first, quick)), may(stripe.disputes.list(first, quick)),
        ])
        return { refused: !pages, lacks: [...(pages ? [] : ['Checkout Sessions (Write)']), ...['Payment Intents (Read)', 'Charges and Refunds (Read)', 'Disputes (Read)'].filter((_, at) => !others[at])] }
      } catch (error) {
        if (error instanceof Stripe.errors.StripeAuthenticationError) return { refused: true, lacks: [] }
        throw error
      }
    }),
    create: async (order) => {
      const metadata = { [RESPONSE]: order.response, [FORM]: order.form, [NUMBER]: String(order.number), [SITE]: order.site }
      const make = (email: string | undefined, key: string) => stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: [{ quantity: 1, price_data: { currency: order.currency.toLowerCase(), unit_amount: order.units, product_data: { name: order.description } } }],
        client_reference_id: order.response, metadata, payment_intent_data: { metadata, description: order.description },
        ...(email && { customer_email: email }), ...(order.donation && { submit_type: 'donate' as const }),
        locale: (localesFor(order.locale).find((code) => LOCALES.has(code)) ?? 'auto') as Stripe.Checkout.SessionCreateParams.Locale,
        expires_at: Math.floor(order.expiresAt / 1000), success_url: order.success, cancel_url: order.cancel,
        // They pay exactly what the form said, in its currency.
        adaptive_pricing: { enabled: false },
        integration_identifier: 'payload-forms_qhvkzmtw',
      }, { idempotencyKey: key })
      try {
        const session = await make(order.email, order.key).catch((error: unknown) => {
          // Stripe is stricter about addresses than the form, and doesn't always say what it refused. They can type it there. No page was made, so another key is safe.
          if (order.email && refusalOf(error, order.expiresAt) === 'other') return make(undefined, `${order.key}-plain`)
          throw error
        })
        if (!session.url) throw new PlainError('Stripe made a payment page without an address.')
        return { id: session.id, url: session.url }
      } catch (error) {
        const refused = refusalOf(error, order.expiresAt)
        if (refused) return { refused, problem: refused === 'time' ? new PlainError('Stripe says that the payment page would close too soon or too late.') : plain(error) }
        if (error instanceof Stripe.errors.StripeIdempotencyError) throw new PlainError('Stripe already has another payment page for this. Nobody can pay on a new one before it says how that one ended.')
        throw plain(error)
      }
    },
    look: (id) => attempt(() => look(id)),
    close: (id) => attempt(async () => {
      try {
        await stripe.checkout.sessions.expire(id)
      } catch (error) {
        // It isn't open anymore. How it ended is what counts.
        if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error
      }
      return look(id)
    }),
    read: async (body, headers) => {
      let event: Stripe.Event
      try {
        event = await stripe.webhooks.constructEventAsync(body, headers.get('stripe-signature') ?? '', webhookSecret)
      } catch (error) {
        // With a good signature, only the short format is refused, which says too little for every version of Stripe's package.
        return error instanceof Stripe.errors.StripeSignatureVerificationError ? { unsigned: claimIn(body) } : 'thin'
      }
      if (!event.id || event.livemode === test) return 'other'
      // Only ids are read here: how the rest looks depends on the version that was chosen for the endpoint.
      const about = event.data.object as { id?: string; object?: string; metadata?: Record<string, string> | null; payment_intent?: string | { id: string } | null }
      if (event.type.startsWith('checkout.session.')) return pageIn(about) ?? 'other'
      if (!/^(refund|charge\.refund|charge\.refunded|charge\.dispute)\b/.test(event.type)) return 'other'
      const reference = idOf(about.payment_intent)
      return reference ? { reference } : 'other'
    },
    pageOf: (reference) => attempt(async () => { const [session] = (await stripe.checkout.sessions.list({ payment_intent: reference, limit: 1 })).data; return session && pageIn(session) }),
  }
}

/**
 * Lets forms ask for money, with Stripe: `payments: stripePayments({ secretKey, webhookSecret })`.
 * Without keys, or with a live key and no `live: true`, forms with a payment can't be published.
 */
export function stripePayments(options: StripePaymentsOptions): PaymentProvider {
  const { live = false, account, keys, origins = [], apiURL } = options
  if (Boolean(account) !== Boolean(keys)) throw new Error('[payload-forms] `account` and `keys` of `stripePayments` need each other: one says whose keys count for a form, the other what they are.')
  if (account && (options.secretKey || options.webhookSecret)) throw new Error('[payload-forms] With `account` and `keys`, `stripePayments` takes no `secretKey` or `webhookSecret` of its own.')
  const bad = Array.isArray(origins) && origins.find((origin) => !URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol))
  if (typeof bad === 'string') throw new Error(`[payload-forms] "${bad}" in \`origins\` of \`stripePayments\` must be an address such as "https://www.example.com".`)
  const connections = new Map<string, { secretKey: string; webhookSecret: string; connection: PaymentAccount }>()
  return {
    originsOf: async (args) => (typeof origins === 'function' ? await origins(args) : origins),
    accountOf: async (args) => {
      if (!account) return 'default'
      const name = await account(args)
      if (name === undefined || name === null || name === '') return
      if (!NAME.test(String(name))) throw new PlainError('`account` of `stripePayments` gave a name with other characters than letters, digits, "-" and "_".')
      return String(name)
    },
    open: async (name, payload): Promise<PaymentAccount | AccountProblem> => {
      // It can come from the address of a webhook, so anyone can write anything there.
      if (!NAME.test(name)) return 'missing'
      const { secretKey, webhookSecret } = (keys ? await keys(name, { payload }) : name === 'default' ? options : undefined) ?? {}
      // The last kind is what Stripe's command line makes for a sandbox. There is none for real money.
      const mode = /^(?:sk|rk)_(test|live)_./.exec(secretKey ?? '')?.[1] ?? /^rkcs_(test)_./.exec(secretKey ?? '')?.[1]
      if (!secretKey || !webhookSecret?.startsWith('whsec_') || !mode) return 'missing'
      if (mode === 'live' && (!live || apiURL)) return 'live'
      const known = connections.get(name)
      if (known && known.secretKey === secretKey && known.webhookSecret === webhookSecret) return known.connection
      const connection = connect(secretKey, webhookSecret, mode === 'test', apiURL)
      connections.set(name, { secretKey, webhookSecret, connection })
      return connection
    },
  }
}
