import { describe, expect, it } from 'vitest'
import { createQuestionTypes, errorMessage, evaluateForm, formatMoney, hiddenBehindPrice, paymentDue, paymentLimits, validateDefinition, validateFollowUps, writeEmail, type EmailFollowUp, type FormDefinition, type Payment, type Question } from '../../src/core/index.js'
import { fromUnits, toUnits } from '../../src/core/payment.js'

const people: Question = { id: 'people', type: 'number', label: 'People', settings: { min: 1, integer: true } }
const gift: Question = { id: 'gift', type: 'number', label: 'Gift', settings: { min: 0, integer: false } }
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
    const all = [extra, { ...gift, settings: {} }, other, inner, total]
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
    ['a hidden question, which a link can fill in', { amountFrom: 'gift' }, [{ ...gift, hidden: true, link: 'gift' }], 'depends on the hidden question “Gift”'],
    ['a hidden question in a calculation', { amountFrom: 'sum' }, [{ ...people, hidden: true, link: 'people' }, sum()], 'depends on the hidden question “People”'],
    ['a hidden question that a calculation multiplies by', { amountFrom: 'sum' }, [gift, { ...people, hidden: true }, sum({ parts: [{ question: 'gift', times: 'people' }] })], 'depends on the hidden question “People”'],
    ['a hidden question deep inside', { amountFrom: 'sum' }, [{ ...people, hidden: true }, { ...sum(), id: 'a' }, { ...sum({ parts: [{ question: 'a' }] }), id: 'b' }, sum({ parts: [{ question: 'b' }] })], 'depends on the hidden question “People”'],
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
  it('needs to know what each number may be that a calculated price comes from, and says at which question', () => {
    const lowest = 'The question “People” counts toward the price, so it needs a lowest number of 0 or more.'
    const kind = 'The question “People” counts toward the price. Choose whether it takes whole numbers only or decimals too.'
    const issues = (settings: object | undefined, payment: object = { amountFrom: 'sum' }, more: Question[] = [sum()]) => validateDefinition(form(payment, [{ ...people, settings } as Question, ...more])).map(({ id, message }) => [id, message])
    for (const settings of [undefined, {}, { integer: true }, { min: -1, integer: true }, { max: 5 }]) expect(issues(settings), JSON.stringify(settings)).toEqual([['people', lowest]])
    expect(issues({ min: 0 })).toEqual([['people', kind]])
    for (const settings of [{ min: 0, integer: true }, { min: 0.5, integer: false }]) expect(issues(settings), JSON.stringify(settings)).toEqual([])
    // As a multiplier, and through another calculation.
    expect(issues({ min: 0 }, undefined, [gift, sum({ currency: 'EUR', parts: [{ question: 'gift', times: 'people' }] } as never)])).toEqual([['people', kind]])
    expect(issues({}, undefined, [{ ...sum({}), id: 'inner' }, sum({ currency: 'EUR', parts: [{ question: 'inner' }] } as never)])).toEqual([['people', lowest]])
    // An amount someone enters is rounded to the currency, so only the lowest counts.
    expect(issues({ min: 1 }, { amountFrom: 'people' })).toEqual([])
    expect(issues({}, { amountFrom: 'people' })).toEqual([['people', lowest]])
    // It counts toward nothing here.
    expect(issues(undefined, { amount: 25 })).toEqual([])
  })
})

describe('a price that a link could change', () => {
  const code: Question = { id: 'code', type: 'shortText', label: { de: 'Kennwort', en: 'Code' }, link: 'code', hidden: true }
  const when = (question: string, value: string | number = 'x') => ({ match: 'all' as const, conditions: [{ question, operator: 'is' as const, value }] })
  const of = (payment: object, ...pages: { showWhen?: object; questions: Question[] }[]): FormDefinition => ({ pages: pages.map((page, index) => ({ id: `p${index}`, ...page })) as never, payment: { currency: 'EUR', description: 'Course', ...payment } as Payment })
  const total = (parts: object[], more: object = {}): Question => ({ id: 'sum', type: 'calculation', label: 'Total', settings: { parts }, ...more })
  const bare: Question = { id: 'people', type: 'number', label: 'People', settings: { min: 1, integer: true } }
  const extra: Question = { id: 'extra', type: 'radio', label: 'Extra', settings: { choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }
  const found = (form: FormDefinition) => {
    const open = hiddenBehindPrice(form).map(({ id }) => id)
    // Publishing and sending go by the same thing.
    const messages = validateDefinition(form)
    expect(messages.map(({ id, path }) => [id, path[0]])).toEqual(open.map(() => ['payment', 'payment']))
    if (open.includes('code')) expect(messages.map(({ message }) => message)).toContain('The price depends on the hidden question “Code”, which anyone can fill in with a link. Show that question to visitors, or take it out of the price and out of the rules it depends on.')
    return open
  }
  it.each<[string, FormDefinition]>([
    ['the rule of the amount itself', of({ amountFrom: 'gift' }, { questions: [code, { ...gift, showWhen: when('code') }] })],
    ['the rule of the question it is multiplied by', of({ amount: 5, times: 'people' }, { questions: [code, { ...bare, showWhen: when('code') }] })],
    ['the rule of a question in the calculation', of({ amountFrom: 'sum' }, { questions: [code, { ...bare, showWhen: when('code') }, total([{ question: 'people', each: 10 }])] })],
    ['the rule of its page', of({ amountFrom: 'sum' }, { questions: [code, gift] }, { showWhen: when('code'), questions: [bare] }, { questions: [total([{ question: 'gift' }, { question: 'people' }])] })],
    ['the rule of the calculation', of({ amountFrom: 'sum' }, { questions: [code, bare, total([{ question: 'people' }], { showWhen: when('code') })] })],
    ['a rule about a question with such a rule', of({ amountFrom: 'sum' }, { questions: [code, { ...extra, showWhen: when('code') }, { ...bare, showWhen: when('extra', 'a') }, total([{ question: 'people' }])] })],
    ['a rule about a question on a page with such a rule', of({ amountFrom: 'sum' }, { questions: [code] }, { showWhen: when('code'), questions: [extra] }, { showWhen: when('extra', 'a'), questions: [bare] }, { questions: [total([{ question: 'people' }])] })],
    ['a rule about a hidden calculation that comes from it', of({ amountFrom: 'sum' }, { questions: [{ ...code, type: 'number' }, total([{ question: 'code' }], { id: 'level', hidden: true }), { ...bare, showWhen: when('level', 1) }, total([{ question: 'people' }])] })],
  ])('is refused because of %s', (_, form) => expect(found(form)).toEqual(['code']))
  it('names every question it depends on', () => {
    expect(found(of({ amountFrom: 'sum' }, { questions: [code, { ...gift, hidden: true, link: 'gift' }, { ...bare, showWhen: when('code') }, total([{ question: 'people', times: 'gift' }])] })).sort()).toEqual(['code', 'gift'])
  })
  it('isn’t seen where there is none', () => {
    // A hidden question that decides something else, one that visitors see, a hidden subtotal, and a rule about it.
    expect(found(of({ amountFrom: 'sum' }, { questions: [code, { ...extra, showWhen: when('code') }, { ...gift, link: 'gift' }, total([{ question: 'gift' }], { id: 'level', hidden: true }), { ...bare, showWhen: when('level', 5) }, total([{ question: 'level' }, { question: 'people' }])] }))).toEqual([])
    expect(found(of({ amount: 25 }, { showWhen: undefined, questions: [code, { ...bare, showWhen: when('code') }] }))).toEqual([])
  })
  it('counts everything before what only an extension can work out', () => {
    const types = createQuestionTypes([{ name: 'x/price', kind: 'number', compute: (_, answers) => (answers.code === 'x' ? 1 : 50), parse: (value) => ({ value: value as number }) }])
    const form = of({ amountFrom: 'own' }, { questions: [code, { id: 'own', type: 'x/price', label: 'Price' }, { ...code, id: 'later', link: 'later' }] })
    expect(hiddenBehindPrice(form, types).map(({ id }) => id)).toEqual(['code'])
    expect(validateDefinition(form, types).map(({ message }) => message).join()).toContain('“Code”')
  })
  it('leaves negative numbers alone that only a rule looks at', () => {
    const form = of({ amountFrom: 'sum' }, { questions: [{ ...gift, settings: {} }, { ...bare, showWhen: when('gift', -5) }, total([{ question: 'people', each: 10 }])] })
    expect(evaluateForm(form, { gift: -5, people: 2 })).toMatchObject({ errors: {}, answers: { sum: 20 } })
  })
  it('doesn’t trip over a form that isn’t one', () => {
    const broken = of({ amountFrom: 'sum' }, { questions: [{ ...code, label: null as never, showWhen: { conditions: [null, 5] } as never }, total([null as never, 7 as never, { question: 'code' }])] })
    expect(validateDefinition(broken).length).toBeGreaterThan(0)
  })

  it('never changes with a hidden answer once it can be published, whatever the form', () => {
    let seed = 20261223
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
    const chance = (part: number) => random() < part
    const value = ({ type }: Question) => (chance(0.2) ? undefined : type === 'number' ? pick([0, 1, 2, 3]) : type === 'radio' ? pick(['a', 'b']) : pick(['x', 'y']))
    const make = (): FormDefinition => {
      const all: Question[] = []
      const rule = () => {
        const sources = all.slice()
        if (!sources.length || !chance(0.4)) return {}
        const conditions = Array.from({ length: chance(0.3) ? 2 : 1 }, () => { const one = pick(sources); return chance(0.3) ? { question: one.id, operator: pick(['answered', 'notAnswered']) } : { question: one.id, operator: pick(['is', 'isNot']), value: one.type === 'number' || one.type === 'calculation' ? pick([0, 1, 2, 3]) : one.type === 'radio' ? pick(['a', 'b']) : 'x' } })
        return { showWhen: { match: pick(['all', 'any']), conditions } as never }
      }
      const pages = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, page) => {
        const own = rule()
        return { id: `page${page}`, ...own, questions: Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
          const id = `q${all.length}`
          const sources = all.filter(({ type }) => type !== 'shortText')
          const numbers = sources.filter(({ type }) => type !== 'radio')
          const kind = sources.length && chance(0.4) ? 'calculation' : pick(['number', 'radio', 'shortText'])
          const question = {
            id, type: kind, label: id.toUpperCase(), ...rule(),
            ...(chance(0.3) && { hidden: true, ...(kind !== 'calculation' && { link: id }) }),
            ...(kind === 'radio' && { settings: extra.settings }),
            ...(kind === 'calculation' && { settings: { start: pick([0, 5]), parts: Array.from({ length: 1 + Math.floor(random() * 2) }, () => { const one = pick(sources); return { question: one.id, ...(one.type === 'radio' ? { values: { a: 5, b: 9 } } : { each: pick([1, 10]) }), ...(numbers.length && chance(0.3) && { times: pick(numbers).id }) } }) } }),
          } as Question
          all.push(question)
          return question
        }) }
      })
      const last = all.filter(({ type, hidden }) => !hidden && (type === 'number' || type === 'calculation')).at(-1)
      return { pages: pages as never, payment: { currency: 'JPY', description: 'x', ...(last ? { amountFrom: last.id } : { amount: 100 }) } }
    }
    const count = { published: 0, withHidden: 0, refused: 0, refusedRightly: 0 }
    for (let round = 0; round < 6000; round++) {
      const form = make()
      const questions = form.pages.flatMap((page) => page.questions)
      const hidden = questions.filter((question) => question.hidden && question.type !== 'calculation')
      const refused = validateDefinition(form).some(({ message }) => message.includes('depends on the hidden question'))
      expect(refused).toBe(hiddenBehindPrice(form).length > 0)
      const answers = Object.fromEntries(questions.map((question) => [question.id, value(question)]))
      const amounts = new Set(Array.from({ length: 8 }, () => {
        const { answers: checked } = evaluateForm(form, { ...answers, ...Object.fromEntries(hidden.map((question) => [question.id, value(question)])) })
        return JSON.stringify(paymentDue(form, checked)) ?? 'nothing'
      }))
      if (refused) { count.refused++; if (amounts.size > 1) count.refusedRightly++; continue }
      count.published++
      if (hidden.length) count.withHidden++
      expect([...amounts], JSON.stringify(form)).toHaveLength(1)
    }
    // Enough of each kind for this to mean something.
    expect(count.withHidden).toBeGreaterThan(500)
    expect(count.refusedRightly).toBeGreaterThan(300)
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
