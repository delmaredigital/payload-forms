import { useState } from 'react'
import { mark, useT, type Translate } from '../builder/translate.js'
import { formatMoney, isOwed, isPaid, type PaymentState } from '../core/index.js'
import type { Request } from './request.js'

/** What a response says about its payment. */
export interface Paying {
  payment?: PaymentState | null; paymentAmount?: number | null; paymentCurrency?: string | null; paymentRefunded?: number | null; paymentTest?: boolean | null
  paymentReference?: string | null; paymentLink?: string | null; paidAt?: string | null
  paymentProblem?: { kind?: 'twice' | 'deleted'; reference?: string; link?: string; amount?: number; refund?: FailedRefund; secondRefund?: FailedRefund } | null
}
interface FailedRefund { amount: number; past?: true }
type WithPlace = Paying & { booking?: 'confirmed' | 'waiting' | 'canceled' | null }

/** The same words as in the CSV file. */
export const PAYMENTS: Record<PaymentState, string> = {
  unpaid: mark('Not paid'), processing: mark('On its way'), paid: mark('Paid'), failed: mark('Payment failed'), partlyRefunded: mark('Partly refunded'), refunded: mark('Refunded'), disputed: mark('Disputed'), disputeLost: mark('Dispute lost'),
}
export const NO_PLACE = mark('Paid, but no place')
/** Everything in red, in one go. */
export const ATTENTION = mark('Needs attention')
/** Someone has to do something about these: give them a place, or the money back. */
const lacksPlace = ({ payment, booking }: WithPlace) => isPaid(payment) && booking === 'canceled'
const TROUBLE = { twice: mark('Paid twice'), deleted: mark('Paid, but deleted'), refund: mark('Refund failed') }
/** What didn't get through when they gave money back, for all payments of a response. While their bank decides about all of it, or has decided, that is what counts. */
const failedRefund = ({ payment, paymentProblem }: Paying) => {
  if (payment !== 'paid' && payment !== 'partlyRefunded' && payment !== 'refunded') return
  const { refund, secondRefund } = paymentProblem ?? {}
  const failed = [refund, secondRefund].filter((one) => one !== undefined)
  const open = failed.filter(({ past }) => !past)
  return open.length ? { amount: open.reduce((sum, { amount }) => sum + amount, 0) } : failed[0]
}
const troubleOf = (response: Paying) => {
  const failed = failedRefund(response)
  return isPaid(response.payment) && response.paymentProblem?.kind || (failed && !failed.past ? 'refund' as const : undefined)
}
/** What someone has to look into, or how it stands. */
function PaymentWords({ response }: { response: WithPlace }) {
  const t = useT()
  const trouble = troubleOf(response)
  return <span className={trouble || lacksPlace(response) ? 'pfb-bad' : undefined}>{t(trouble ? TROUBLE[trouble] : lacksPlace(response) ? NO_PLACE : PAYMENTS[response.payment!])}</span>
}
const money = (amount: number | null | undefined, { paymentCurrency }: Paying, t: Translate) => formatMoney(amount ?? 0, paymentCurrency ?? '', t.locale)

/** In the list: the amount, and how it stands. */
export function PaymentCell({ response }: { response: WithPlace }) {
  const t = useT()
  if (!response.payment) return ''
  return <><PaymentWords response={response} /> · {money(response.paymentAmount, response, t)}{response.paymentTest && <> <span className="pfb-testing">{t('Test')}</span></>}</>
}

/** Where a filter looks. */
export function paymentWhere(where: URLSearchParams, payment: string): void {
  if (payment === 'attention') {
    // The same as on the server, for the CSV file.
    where.set('where[and][5][or][0][payment][equals]', 'disputed')
    where.set('where[and][5][or][1][and][0][payment][in]', 'paid,partlyRefunded')
    where.set('where[and][5][or][1][and][1][or][0][paymentProblem][exists]', 'true')
    where.set('where[and][5][or][1][and][1][or][1][booking][equals]', 'canceled')
  } else if (payment === 'noPlace') {
    where.set('where[and][5][payment][in]', 'paid,partlyRefunded,disputed')
    where.set('where[and][6][booking][equals]', 'canceled')
  } else if (payment) where.set('where[and][5][payment][equals]', payment)
}

/** What there is to know and to do about it, in words. */
function advise(response: WithPlace, t: Translate): string {
  const { payment, booking } = response
  const trouble = troubleOf(response)
  const failed = failedRefund(response)
  if (failed && !failed.past) {
    // Stripe won't take another refund, so nothing here may ask for one.
    if (trouble === 'deleted') return t('This payment came in after the response had been deleted, so its answers are gone. Open it in Stripe to see who paid.')
    if (trouble === 'twice') return t('They paid for this twice, so they should get one of the two payments back.')
    return lacksPlace(response) ? t('They also have no place. Instead of paying them back, you can give them one.') : ''
  }
  if (trouble === 'deleted') return t('This payment came in after the response had been deleted, so its answers are gone. Open it in Stripe to see who paid, and refund it there if they should have their money back.')
  if (trouble === 'twice') return t('They paid for this a second time. Refund one of the two payments in Stripe.')
  if (lacksPlace(response)) return t('They paid, but have no place: it was canceled, or their payment came in too late. Give them a place, or refund them in Stripe.')
  if (payment === 'unpaid') return booking === 'waiting' ? t('They pay once you give them a place.') : booking === 'canceled' ? t('We haven’t heard of a payment, and their place is free for others. Check with Stripe if they say that they paid.') : t('We haven’t heard of a payment yet. Check with Stripe if they say that they paid.')
  if (payment === 'processing') return t('Their bank is still working on it. That can take a few days, and Stripe tells us how it ends.')
  if (payment === 'failed') return t('The payment didn’t go through, and nothing was charged. They can try again.')
  if (payment === 'disputed') return t('They asked their bank for the money back. Answer in Stripe, before the deadline it names.')
  if (booking === 'confirmed' && payment === 'refunded') return t('They still have their place. Cancel it if someone else should have it.')
  if (payment === 'disputeLost') return booking === 'confirmed' ? t('Their bank gave the money back to them. They still have their place.') : t('Their bank gave the money back to them.')
  return ''
}

/** The payment of one response. */
export function PaymentDetails({ response, request, path, onChanged }: { response: WithPlace; request: Request; /** Of the endpoint for this response. */ path: string; onChanged: () => Promise<void> }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>()
  const [link, setLink] = useState('')
  const { payment, paymentRefunded, paymentTest, paymentLink, paidAt, booking } = response
  if (!payment) return null
  const ask = async (work: () => Promise<{ text: string; bad?: boolean }>) => { setBusy(true); setSaid(undefined); setSaid(await work()); setBusy(false) }
  const failed = (message: string | undefined) => ({ text: message ? t.message(message) : t('That didn’t work. Try again.'), bad: true })
  const check = () => ask(async () => {
    const result = await request(path, 'POST', {})
    if (!result.ok) return failed(result.message)
    await onChanged()
    return { text: t('This is what Stripe says right now.') }
  })
  const copy = () => ask(async () => {
    const result = await request<{ link: string }>(path, 'POST', { link: true })
    if (!result.ok) return failed(result.message)
    // Not every browser lets a page copy. Then they can do it themselves.
    try { await navigator.clipboard.writeText(result.data.link) } catch { setLink(result.data.link); return { text: '' } }
    return { text: t('The link is copied.') }
  })
  const advice = advise(response, t)
  const failedOne = failedRefund(response)
  const second = troubleOf(response) === 'twice' ? response.paymentProblem?.link : undefined
  return (
    <div className="pfb-money" role="group" aria-label={t('Payment')}>
      <div className="pfb-money__top">
        <strong>{money(response.paymentAmount, response, t)}</strong>
        <PaymentWords response={response} />
        {paymentTest && <span className="pfb-testing">{t('Test payment')}</span>}
      </div>
      {paymentRefunded ? <p>{t('{amount} given back.', { amount: money(paymentRefunded, response, t) })}</p> : null}
      {paidAt && <p>{t('Paid on {date}.', { date: new Date(paidAt).toLocaleString(t.locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>}
      {failedOne && <p>{t(failedOne.past ? 'A refund failed earlier. You’ve given that money back since.' : '{amount} didn’t get through when you gave money back, so you still have it. Pay it back another way, such as by bank transfer: Stripe usually doesn’t allow another refund to the same card.', { amount: money(failedOne.amount, response, t) })}</p>}
      {advice && <p>{advice}</p>}
      <div className="pfb-money__links">
        {paymentLink && <a href={paymentLink} target="_blank" rel="noopener noreferrer">{t('Open in Stripe')}</a>}
        {second && <a href={second} target="_blank" rel="noopener noreferrer">{t('Open the second payment in Stripe')}</a>}
        {(payment === 'unpaid' || payment === 'failed') && booking !== 'waiting' && <button type="button" className="pfb-link" disabled={busy} onClick={() => void copy()}>{t('Copy the link to pay')}</button>}
        {!(isOwed(payment) && booking === 'waiting') && <button type="button" className="pfb-link" disabled={busy} onClick={() => void check()}>{t('Check with Stripe now')}</button>}
      </div>
      {link && <input className="pfb-input" readOnly aria-label={t('Link to pay')} value={link} onFocus={(event) => event.target.select()} />}
      <p role="status" className={said?.bad ? 'pfb-problem' : undefined}>{said?.text}</p>
    </div>
  )
}
