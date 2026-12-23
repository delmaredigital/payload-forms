import { describe, expect, it } from 'vitest'
import { errorMessage, evaluateForm, formatMoney, isPriceOpen, paymentDue, paymentLimits, validateDefinition, validateFollowUps, writeEmail, type EmailFollowUp, type FormDefinition, type Payment, type Question } from '../../src/core/index.js'
import { fromUnits, toUnits } from '../../src/core/payment.js'

const people: Question = { id: 'people', type: 'number', label: 'People', settings: { min: 1, integer: true } }
const gift: Question = { id: 'gift', type: 'number', label: 'Gift' }
const email: Question = { id: 'email', type: 'email', label: 'Email' }
const sum = (settings: object = { currency: 'EUR' }): Question => ({ id: 'sum', type: 'calculation', label: 'Total', settings: { parts: [{ question: 'people', each: 10 }], ...settings } })
const form = (payment: object | undefined, questions: Question[] = [people, gift, email, sum()]): FormDefinition => ({ pages: [{ id: 'p', questions }], ...(payment && { payment: { currency: 'EUR', description: 'Course', ...payment } as Payment }) })
const problems = (payment: object, questions?: Question[]) => validateDefinition(form(payment, questions)).map(({ message }) => message)

describe('what there is to pay', () => {
  const due = (payment: object, answers: object) => paymentDue(form(payment), answers as never)
  it('is the price, times how many there are', () => {
    expect(due({ amount: 25 }, {})).toEqual({ amount: 25, currency: 'EUR' })
    expect(due({ amount: 19.9, times: 'people' }, { people: 3 })).toEqual({ amount: 59.7, currency: 'EUR' })
    expect(due({ amount: 25, times: 'people' }, {})).toEqual({ amount: 25, currency: 'EUR' })
  })
  it('is what an answer or a calculation says, rounded to what the currency has', () => {
    expect(due({ amountFrom: 'gift' }, { gift: 10.005 })).toEqual({ amount: 10.01, currency: 'EUR' })
    expect(due({ amountFrom: 'gift', currency: 'JPY' }, { gift: 99.5 })).toEqual({ amount: 100, currency: 'JPY' })
  })
  it('is nothing without an amount', () => {
    for (const answers of [{}, { gift: 0 }, { gift: -5 }, { gift: 0.001 }, { gift: '5' }]) expect(due({ amountFrom: 'gift' }, answers), JSON.stringify(answers)).toBeUndefined()
    expect(paymentDue(form(undefined), {})).toBeUndefined()
  })
  it('has to be enough and not too much', () => {
    const { errors } = evaluateForm(form({ amountFrom: 'gift' }), { gift: 0.49 })
    expect(errors).toEqual({ gift: { code: 'amountTooSmall', limit: 'EUR 0.5' } })
    expect(errorMessage(errors.gift!, undefined, 'de')).toMatch(/^The amount has to be at least 0,50\s€\.$/)
    expect(evaluateForm(form({ amountFrom: 'gift' }), { gift: 1e6 }).errors.gift).toEqual({ code: 'amountTooLarge', limit: 'EUR 999999.99' })
    // Of a price, it is the question that multiplies it.
    expect(evaluateForm(form({ amount: 25, times: 'people' }), { people: 100_000 }).errors).toEqual({ people: { code: 'amountTooLarge', limit: 'EUR 999999.99' } })
    // The server says it at the calculation that comes from it.
    expect(evaluateForm(form({ amountFrom: 'sum' }), { people: 100_000 }).errors).toEqual({ sum: { code: 'amountTooLarge', limit: 'EUR 999999.99' } })
  })
  it('can’t be lowered with a number below zero', () => {
    const extra: Question = { id: 'extra', type: 'number', label: 'Extra', settings: { min: -10 } }
    const other: Question = { id: 'other', type: 'number', label: 'Other' }
    const inner: Question = { ...sum({ parts: [{ question: 'extra' }] }), id: 'inner' }
    const total = sum({ start: 100, parts: [{ question: 'inner', times: 'gift' }] })
    const all = [extra, gift, other, inner, total]
    const seen = (answers: object, payment: object | null = { amountFrom: 'sum' }) => evaluateForm(form(payment ?? undefined, all), answers)
    // Directly, as a multiplier, through another calculation, and also when the question itself allows it.
    expect(seen({ extra: -5, gift: 1 }).errors).toEqual({ extra: { code: 'tooSmall', limit: 0 } })
    expect(seen({ extra: 5, gift: -1 }).errors).toEqual({ gift: { code: 'tooSmall', limit: 0 } })
    expect(evaluateForm(form({ amountFrom: 'gift' }), { gift: -5 }).errors).toEqual({ gift: { code: 'tooSmall', limit: 0 } })
    expect(seen({ extra: 0, gift: 0, other: -5 }).errors).toEqual({})
    // Nothing else changes.
    expect(seen({ extra: -5, gift: -1 }, null).errors).toEqual({})
  })
  it('is counted in the smallest unit', () => {
    expect([toUnits(19.99, 'USD'), toUnits(1.005, 'USD'), toUnits(500, 'JPY'), toUnits(500, 'ISK'), toUnits(500, 'UGX'), toUnits(4.35, 'EUR')]).toEqual([1999, 101, 500, 50_000, 50_000, 435])
    expect([fromUnits(1999, 'USD'), fromUnits(500, 'JPY'), fromUnits(50_000, 'ISK')]).toEqual([19.99, 500, 500])
    for (let cents = 1; cents < 20_000; cents += 7) expect(toUnits(fromUnits(cents, 'USD'), 'USD')).toBe(cents)
  })
  it('is written as people do', () => {
    expect([formatMoney(25, 'USD', 'en'), formatMoney(1500, 'JPY', 'en'), formatMoney(1500, 'ISK', 'en').replace(/\s/, ' '), formatMoney(1, 'nonsense')]).toEqual(['$25.00', '¥1,500', 'ISK 1,500', '1 nonsense'])
    expect(paymentLimits('IDR').max).toBeGreaterThan(paymentLimits('USD').max)
  })
})

describe('publishing a form with a payment', () => {
  it('works with each kind of price', () => {
    for (const payment of [{ amount: 25 }, { amount: 25, times: 'people', email: 'email', holdMinutes: 60 }, { amountFrom: 'gift', donation: true }, { amountFrom: 'sum' }]) expect(problems(payment), JSON.stringify(payment)).toEqual([])
    expect(problems({ amountFrom: 'sum', currency: 'USD' }, [people, sum({})])).toEqual([])
  })
  it.each<[string, object, Question[] | undefined, string]>([
    ['no price', {}, undefined, 'Say how much people pay.'],
    ['too low', { amount: 0.3 }, undefined, 'The price has to be from €0.50 to €999,999.99.'],
    ['zero', { amount: 0 }, undefined, 'The price has to be from'],
    ['not a number', { amount: '25' }, undefined, 'The price has to be from'],
    ['too many digits', { amount: 9.999 }, undefined, 'more digits after the point'],
    ['cents in yen', { amount: 100.5, currency: 'JPY' }, undefined, 'more digits after the point'],
    ['a currency nobody can pay in', { amount: 25, currency: 'KWD' }, undefined, 'Choose a currency'],
    ['no currency', { amount: 25, currency: undefined }, undefined, 'Choose a currency'],
    ['no text', { amount: 25, description: ' ' }, undefined, 'Write what the payment is for.'],
    ['two prices', { amount: 25, amountFrom: 'gift' }, undefined, 'The payment is not valid.'],
    ['a question that is gone', { amountFrom: 'gone' }, undefined, 'The question that says how much to pay is gone.'],
    ['another kind of question', { amountFrom: 'email' }, undefined, 'The question that says how much to pay is gone.'],
    ['a calculation in another currency', { amountFrom: 'sum', currency: 'USD' }, undefined, 'need the same currency'],
    ['a hidden question, which a link can fill in', { amountFrom: 'gift' }, [{ ...gift, hidden: true, link: 'gift' }], 'can’t come from a hidden question'],
    ['a hidden question in a calculation', { amountFrom: 'sum' }, [{ ...people, hidden: true, link: 'people' }, sum()], 'can’t be calculated with a hidden question'],
    ['a hidden question that a calculation multiplies by', { amountFrom: 'sum' }, [gift, { ...people, hidden: true }, sum({ parts: [{ question: 'gift', times: 'people' }] })], 'can’t be calculated with a hidden question'],
    ['a hidden question deep inside', { amountFrom: 'sum' }, [{ ...people, hidden: true }, { ...sum(), id: 'a' }, { ...sum({ parts: [{ question: 'a' }] }), id: 'b' }, sum({ parts: [{ question: 'b' }] })], 'can’t be calculated with a hidden question'],
    ['a restricted question', { amountFrom: 'gift' }, [{ ...gift, restricted: true }], 'only some people may see'],
    ['half a person', { amount: 25, times: 'people' }, [{ ...people, settings: { min: 1 } }], 'whole number of 1 or more'],
    ['nobody', { amount: 25, times: 'people' }, [{ ...people, settings: { integer: true } }], 'whole number of 1 or more'],
    ['a restricted email', { amount: 25, email: 'email' }, [{ ...email, restricted: true }], 'can’t use an email address'],
    ['an email that is gone', { amount: 25, email: 'x' }, undefined, 'email address for the payment page is gone'],
    ['too short', { amount: 25, holdMinutes: 5 }, undefined, 'from 30 minutes to 24 hours'],
    ['something misspelled', { amount: 25, tip: true }, undefined, 'Unknown property "tip".'],
  ])('is refused with %s', (_, payment, questions, message) => {
    expect(problems(payment, questions).join(' ')).toContain(message)
    expect(validateDefinition(form(payment, questions)).find((issue) => issue.message.includes(message))!.id).toBe('payment')
  })
})

describe('a price that a link could change', () => {
  it('is found also in a form that was stored before', () => {
    const hidden = { ...people, hidden: true }
    expect(isPriceOpen(form({ amountFrom: 'sum' }))).toBe(false)
    expect(isPriceOpen(form({ amountFrom: 'sum' }, [hidden, sum()]))).toBe(true)
    expect(isPriceOpen(form({ amount: 5, times: 'people' }, [hidden]))).toBe(true)
    expect(isPriceOpen(form({ amount: 5 }, [hidden]))).toBe(false)
    // A hidden subtotal is still worked out by the form.
    const subtotal = [people, { ...sum(), id: 'a', hidden: true }, sum({ parts: [{ question: 'a' }] })]
    expect([isPriceOpen(form({ amountFrom: 'sum' }, subtotal)), problems({ amountFrom: 'sum', currency: 'EUR' }, [people, { ...sum(), id: 'a', hidden: true }, sum({ currency: 'EUR', parts: [{ question: 'a' }] })])]).toEqual([false, []])
  })
})

describe('emails about a payment', () => {
  const mail = (message: string, more: object = {}): EmailFollowUp => ({ id: 'f', type: 'email', to: { question: 'email' }, subject: 'Pay {{_amount}}', message, ...more })
  const payment = { amount: '€25.00', link: 'http://x.example/a?b=1&pf-payment=1.a_b_c.d*e' }
  it('have the amount and the link', () => {
    const { subject, text, html } = writeEmail(mail('**{{_amount}}**: [Pay]({{_payment}}), {{_payment}}'), [], { payment, toVisitor: true })
    expect(subject).toBe('Pay €25.00')
    expect(text).toBe('€25.00: Pay (http://x.example/a?b=1&pf-payment=1.a_b_c.d%2Ae), http://x.example/a?b=1&pf-payment=1.a_b_c.d%2Ae')
    expect(html.match(/<a href="http:\/\/x\.example\/a\?b=1&#38;pf-payment=1\.a_b_c\.d%2Ae">/g)).toHaveLength(2)
  })
  it('say nothing when there was nothing to pay', () => {
    expect(writeEmail(mail('Hello {{_payment}}'), []).text.trim()).toBe('Hello')
  })
  it('can only be published with a payment', () => {
    const types = undefined
    expect(validateFollowUps([mail('{{_payment}}')], form(undefined), types).map(({ message }) => message)).toEqual(['Follow-up 1: the text mentions the payment, but this form no longer has one.'])
    expect(validateFollowUps([mail('{{_payment}}', { after: 'sending' })], form({ amount: 25 }), types)).toEqual([])
    expect(validateFollowUps([mail('Hi', { after: 'never' })], form({ amount: 25 }), types)).toHaveLength(1)
  })
})
