/*
 * What every form has to know about payments, because someone can come back from
 * paying at any moment. The rest is in `Payment.tsx` and only loaded by forms
 * that ask for money.
 */

/** How a payment stands, as the server says. `token` lets this visitor ask again. */
export interface PaymentToMake {
  token: string
  state: 'unpaid' | 'processing' | 'paid' | 'failed' | 'refunded' | 'waiting'
  amount: number
  currency: string
  /** No real money moves. */
  test?: boolean
  /** The payment page. */
  url?: string
  heldUntil?: string
  place?: 'full' | 'missing'
  closed?: true
  /** The payment service doesn't take an amount as small as this one. */
  tooSmall?: true
}
/** What this tab knows about a payment before it has asked. */
export interface PaymentStart { token: string; status?: PaymentToMake; /** They are on their way to the payment page. */ leaving?: boolean; /** They come from the payment page, and it says that they paid. */ returned?: boolean }

const PARAMETER = 'pf-payment'
/** Behind the token when the payment page says that they paid. */
const PAID = '.paid'
/**
 * Whether this address says something about a payment for this form. Takes it off
 * the address, so that nobody passes it on by accident. With `keep` it stays: a
 * form that has closed can't be loaded again without it. That they paid is only
 * what the address says, so it makes us wait for the server, and nothing more.
 */
export function takeReturn(form: string | number, keep = false): PaymentStart | undefined {
  const url = new URL(location.href)
  const given = url.searchParams.get(PARAMETER)
  // Another form on the page can be the one it is for.
  if (!given?.startsWith(`${form}.`)) return
  const [own, id, signature, paid] = given.split('.')
  const token = [own, id, signature].join('.')
  if (!keep) replace(url)
  return { token, returned: paid === 'paid' }
}
/** We know how it went, so after a reload there is nothing to wait for. */
export function endReturn({ token }: PaymentStart): void {
  const url = new URL(location.href)
  if (url.searchParams.get(PARAMETER) === token + PAID) replace(url, token)
}
function replace(url: URL, token?: string) {
  if (token) url.searchParams.set(PARAMETER, token)
  else url.searchParams.delete(PARAMETER)
  history.replaceState(history.state, '', url)
}
/** What this tab remembers of a payment, also that they come from paying. */
export const toStored = ({ token, returned }: PaymentStart): string => token + (returned ? PAID : '')
export const fromStored = (stored: string): PaymentStart => stored.endsWith(PAID) ? { token: stored.slice(0, -PAID.length), returned: true } : { token: stored }
/** The token in the address, for a form that would otherwise be closed. */
export const returnIn = (form: string | number): string | undefined => {
  const given = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(PARAMETER)
  return given?.startsWith(`${form}.`) ? given : undefined
}
