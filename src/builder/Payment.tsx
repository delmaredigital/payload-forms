import { useState } from 'react'
import { formatMoney, HOLD, linksToPayment, PAYMENT_CURRENCIES, paymentLimits, placeLimits, type FollowUp, type Payment } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf } from './meta.js'
import * as ops from './ops.js'
import { mark, useT } from './translate.js'
import { Check, NumberRow, Row, Segments, SelectRow, TextRow } from './ui.js'

/** Whether a form can take money right now. The server decides that; the builder only shows it. */
export type PaymentConnection = { ready: true; /** No real money moves. */ test: boolean; /** What someone should look into, in English. */ warnings?: readonly string[] } | { ready: false; /** In English. */ message: string }

type Mode = 'fixed' | 'calculation' | 'free'
const MODES: readonly { value: Mode; label: string }[] = [
  { value: 'fixed', label: mark('A set price') }, { value: 'calculation', label: mark('A calculated price') }, { value: 'free', label: mark('What they enter') },
]
/** In minutes. */
const HOLDS = [HOLD.min, 60, 180, HOLD.max]

/** What people pay when they send the form, and what happens to their place meanwhile. */
export function PaymentSettings({ connection, title, followUps }: { connection?: PaymentConnection; /** Of the form, to start with. */ title: string; followUps: readonly FollowUp[] }) {
  const t = useT()
  const { definition, types, edit, read, write, words } = useEditor()
  const { payment } = definition
  // Which kind it is shows in the question, but someone can choose a kind before there is a question for it.
  const [chosen, setChosen] = useState<Mode>()
  const set = (changes: Partial<Payment>, tag?: string) => edit((form) => ops.setPayment(form, changes, types), tag && `payment:${tag}`)
  const asked = ops.listQuestions(definition).map(({ question }) => question)
  // Everyone who pays has to see the price, and everyone who sees responses sees what was paid.
  const fits = asked.filter((question) => types.get(question.type)?.kind === 'number' && question.type !== 'rating' && !question.restricted && !question.hidden)
  const sources = { calculation: fits.filter(({ type }) => type === 'calculation'), free: fits.filter(({ type }) => type !== 'calculation') }
  const emails = asked.filter(({ type, restricted }) => type === 'email' && !restricted)
  const from = asked.find(({ id }) => id === payment?.amountFrom)
  const mode: Mode = chosen ?? (payment?.amountFrom === undefined ? 'fixed' : from && from.type !== 'calculation' ? 'free' : 'calculation')
  const option = (question: (typeof asked)[number]) => ({ value: question.id, label: nameOf(question, words) })
  /** What was chosen stays in the list when it no longer fits, so that it can be seen and replaced. */
  const pick = (questions: typeof asked, id: string | undefined) => [...(id === undefined || questions.some((question) => question.id === id) ? [] : [{ value: id, label: t('Choose a question') }]), ...questions.map(option)]
  const turnOn = () => {
    const calculated = sources.calculation.find(({ settings }) => settings?.currency !== undefined)?.settings?.currency
    set({ currency: typeof calculated === 'string' && PAYMENT_CURRENCIES.includes(calculated) ? calculated : 'USD', description: write(undefined, title.trim()), ...(emails[0] && { email: emails[0].id }) })
  }
  const choose = (next: Mode) => {
    setChosen(next)
    const first = next === 'fixed' ? undefined : sources[next][0]
    set({ amount: undefined, amountFrom: first?.id })
  }
  const askForAmount = () => {
    const question = ops.startQuestion('number', t('How much would you like to give?'), [])
    edit((form) => ops.setPayment(ops.addQuestion(form, question, form.pages.at(-1)!.id), { amountFrom: question.id }, types))
  }
  const names = new Intl.DisplayNames([t.locale ?? 'en'], { type: 'currency', fallback: 'code' })
  const currencies = PAYMENT_CURRENCIES.map((code) => ({ value: code, label: `${names.of(code)} (${code})` }))
  const limited = placeLimits(definition).size > 0
  const hold = payment?.holdMinutes ?? (limited ? HOLD.min : HOLD.max)
  const say = (minutes: number) => (minutes < 60 ? t({ one: '{count} minute', other: '{count} minutes' }, { count: minutes }) : t({ one: '{count} hour', other: '{count} hours' }, { count: minutes / 60 }))
  const description = read(payment?.description)

  return (
    <section>
      <h2>{t('Payment')}</h2>
      <div className="pfb-stack">
        <Check label={t('People pay when they send this form')} checked={Boolean(payment)} onChange={(on) => { setChosen(undefined); if (on) turnOn(); else edit((form) => ops.patch(form, { payment: undefined })) }} hint={payment ? undefined : t('For a course, an event or a donation. They pay on a page of Stripe, so card numbers never reach your site.')} />
        {payment && (
          <>
            {connection && <Connected connection={connection} />}
            <div>
              <div className="pfb-label" aria-hidden="true">{t('What they pay')}</div>
              <Segments wide label={t('What they pay')} value={mode} options={MODES.map(({ value, label }) => ({ value, label: t(label) }))} onChange={(value) => choose(value as Mode)} />
            </div>
            {mode === 'fixed' && (
              <NumberRow
                label={t('Price')} min={paymentLimits(payment.currency).min} step="any" value={payment.amount} onChange={(amount) => set({ amount }, 'amount')}
                hint={payment.amount === undefined ? t('At least {amount}.', { amount: formatMoney(paymentLimits(payment.currency).min, payment.currency, t.locale) }) : undefined}
              />
            )}
            {mode === 'fixed' && (sources.free.length > 0 || payment.times !== undefined) && (
              <SelectRow
                label={t('Multiply the price by')} value={payment.times ?? ''} onChange={(times) => set({ times: times || undefined })}
                options={[{ value: '', label: t('Nothing, it is the same for everyone') }, ...pick(sources.free, payment.times).map(({ value, label }) => ({ value, label: t('The answer to “{question}”', { question: label }) }))]}
                hint={payment.times ? t('Such as how many people come. Someone who isn’t asked pays the price once.') : undefined}
              />
            )}
            {mode === 'calculation' && (sources.calculation.length || payment.amountFrom !== undefined
              ? <SelectRow label={t('Take the price from')} value={payment.amountFrom ?? ''} options={[...(payment.amountFrom === undefined ? [{ value: '', label: t('Choose a question') }] : []), ...pick(sources.calculation, payment.amountFrom)]} onChange={(id) => { if (id) set({ amountFrom: id }) }} hint={t('It is worked out again when the form is sent. Someone whose price is 0 doesn’t pay.')} />
              : <p className="pfb-hint">{t('Add a question of the kind Calculation under Build first. It can add up prices for choices, or give a price for each person.')}</p>)}
            {mode === 'free' && (sources.free.length || payment.amountFrom !== undefined
              ? <SelectRow label={t('Take the amount from')} value={payment.amountFrom ?? ''} options={[...(payment.amountFrom === undefined ? [{ value: '', label: t('Choose a question') }] : []), ...pick(sources.free, payment.amountFrom)]} onChange={(id) => { if (id) set({ amountFrom: id }) }} hint={t('Someone who leaves it empty sends the form without paying. Make the question required if everyone has to pay.')} />
              : <p className="pfb-hint">{t('No question asks for an amount yet.')} <button type="button" className="pfb-link" onClick={askForAmount}>{t('Add one')}</button></p>)}
            <SelectRow label={t('Currency')} value={payment.currency} options={PAYMENT_CURRENCIES.includes(payment.currency) ? currencies : [{ value: payment.currency, label: payment.currency }, ...currencies]} onChange={(currency) => set({ currency })} />
            <TextRow label={t('What it is for')} value={description.value} placeholder={description.hint || t('Such as “Bread course, May 4”')} onChange={(value) => set({ description: write(payment.description, value) }, 'description')} hint={t('Visitors see it on the payment page and on their receipt.')} />
            {(emails.length > 0 || payment.email !== undefined) && (
              <SelectRow label={t('Fill in their email address from')} value={payment.email ?? ''} options={[{ value: '', label: t('Nothing, they type it there') }, ...pick(emails, payment.email)]} onChange={(email) => set({ email: email || undefined })} />
            )}
            <Check label={t('This is a donation')} checked={payment.donation === true} onChange={(on) => set({ donation: on || undefined })} hint={t('The button on the payment page then says that they donate.')} />
            <Row
              label={t('Time to pay')}
              hint={limited
                ? t('Their place is kept for this long. If they haven’t paid by then, it is free for someone else, and the response stays as “Not paid”. If a payment still comes in later, they get a place if one is left. If not, the response says “Paid, but no place”, and you give them a place or refund them in Stripe.')
                : t('They can start again afterwards. A response nobody paid for stays under Responses as “Not paid”.')}
            >
              {(id, describedBy) => (
                <select id={id} aria-describedby={describedBy} className="pfb-input pfb-select" value={hold} onChange={(event) => set({ holdMinutes: Number(event.target.value) })}>
                  {[...new Set([...HOLDS, hold])].sort((a, b) => a - b).map((minutes) => <option key={minutes} value={minutes}>{say(minutes)}</option>)}
                </select>
              )}
            </Row>
            {definition.places?.waitingList && !linksToPayment(followUps) && <p className="pfb-hint">{t('Nobody on the waiting list pays before you give them a place. Add an email to the visitor below, sent as soon as they send the form, and insert “{name}”, so that they can pay then.', { name: t('Link to pay') })}</p>}
          </>
        )}
      </div>
    </section>
  )
}

function Connected({ connection }: { connection: PaymentConnection }) {
  const t = useT()
  if (!connection.ready) return <p className="pfb-callout pfb-callout--bad">{t.message(connection.message)}</p>
  return (
    <>
      {connection.warnings?.map((warning) => <p key={warning} className="pfb-callout pfb-callout--bad">{t.message(warning)}</p>)}
      {connection.test
        ? <p className="pfb-callout"><strong>{t('Test mode')}</strong> {t('No real money moves. Pay with the card number 4242 4242 4242 4242, any later date and any three digits.')}</p>
        : <p className="pfb-callout">{t('Payments are real: people are charged as soon as they pay.')}</p>}
    </>
  )
}
