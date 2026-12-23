import type { Payload } from 'payload'
import type { FormInfo } from './options.js'

/*
 * What the plugin needs from a payment service. Only `stripe/index.ts` knows
 * which one it is. Not an interface for others to build on yet: it can change.
 */

export interface PaymentOrder {
  /** Ids of the response and its form, and the mark of this site, so that the service can say which one an event is about. */
  response: string
  form: string
  site: string
  /** Stays the same when the same page is asked for again. Two requests with one key make one page. */
  key: string
  /** Which page of this response it is, from 1. */
  number: number
  /** In the smallest unit of the currency. */
  units: number
  currency: string
  description: string
  email?: string
  locale?: string
  donation?: boolean
  /** In milliseconds. */
  expiresAt: number
  /** Where the visitor goes afterwards. */
  success: string
  cancel: string
}

/** Which page of which response something at the payment service is about, by what it was made with. */
export interface PaymentPage { response: string; session: string; number?: number; form?: string; /** Several sites can share one account, such as a copy to try things on. */ site?: string }

/** How a payment page and its payment stand right now. */
export type PaymentLook =
  | { state: 'open'; url: string }
  /** Nobody can pay there anymore, and nobody has. */
  | { state: 'expired' }
  /** The service doesn't know it with these keys. */
  | { state: 'unknown' }
  | { state: 'processing' | 'failed'; reference?: string; link?: string }
  | { state: 'paid'; reference?: string; link?: string; units: number; currency: string; /** In the smallest unit. Undefined when the key may not read it. */ refunded: number | undefined; /** Refunds that didn't get through, so that money is still here. The latest first. */ failedRefunds?: readonly FailedRefund[]; /** `unknown` when there can be one, and the key may not read it. */ dispute?: 'open' | 'lost' | 'unknown'; at?: string }

export interface FailedRefund { id: string; /** In the smallest unit. */ units: number; reason?: string; /** What was given back by refunds made after this one. */ later: number }

/**
 * Why no page was made. The same request would get the same answer for a day,
 * so the next one needs another key. `time`: it would close too soon or too
 * late. `amount`: too small. `key`: the key was refused. `service`: something
 * went wrong over there.
 */
export interface Refusal { refused: 'time' | 'amount' | 'key' | 'service' | 'other'; problem: Error }
/** What the key may do. `refused` when nobody can pay with it, `lacks` names the permissions it should have as well. */
export interface KeyCheck { refused: boolean; lacks: readonly string[] }

export interface PaymentAccount {
  /** No real money moves. */
  test: boolean
  /** Asks the service whether it takes the key. Fails when it can't be reached. `thorough` also tries whether the key may do more than read. */
  check(thorough: boolean): Promise<KeyCheck>
  /** Fails when it isn't known whether a page was made, or when there is another one for the same key. */
  create(order: PaymentOrder): Promise<{ id: string; url: string } | Refusal>
  look(id: string): Promise<PaymentLook>
  /** Closes a page, if nobody has paid there yet, and says how it stands then. */
  close(id: string): Promise<PaymentLook>
  /** `unsigned` when the signature is wrong, with what it claims to be about. `other` when it is about something else, `thin` when the endpoint was set up with a format that can't be read. */
  read(body: Buffer, headers: Headers): Promise<PaymentPage | { /** The payment, when the event names nothing else. */ reference: string } | 'other' | 'thin' | { unsigned: PaymentPage | undefined }>
  /** Which page a payment was made on. */
  pageOf(reference: string): Promise<PaymentPage | undefined>
}
/** `live` when the key moves real money, and the site hasn't said that it may. */
export type AccountProblem = 'missing' | 'live'

export interface PaymentProvider {
  /** The name of the account a form is paid to. */
  accountOf(args: { payload: Payload; form: FormInfo }): Promise<string | undefined>
  open(account: string, payload: Payload): Promise<PaymentAccount | AccountProblem>
  /** Where else visitors may come back to. */
  originsOf(args: { payload: Payload; form: FormInfo }): Promise<readonly string[]>
}
