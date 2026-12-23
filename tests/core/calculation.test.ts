import { describe, expect, it } from 'vitest'
import { calculate, defaultQuestionTypes as types, evaluateForm, formatAnswer, getSteps, validateDefinition, type CalculationSettings, type FormDefinition, type Question } from '../../src/core/index.js'
import * as ops from '../../src/builder/ops.js'

const course: Question = { id: 'course', type: 'radio', label: 'Course', settings: { choices: [{ id: 'bread', label: 'Bread' }, { id: 'cake', label: 'Cake' }] } }
const extras: Question = { id: 'extras', type: 'checkboxes', label: 'Extras', settings: { choices: [{ id: 'lunch', label: 'Lunch' }, { id: 'apron', label: 'Apron' }] } }
const people: Question = { id: 'people', type: 'number', label: 'People', settings: { min: 1, integer: true } }
const member: Question = { id: 'member', type: 'checkbox', label: 'I’m a member' }
const settings: CalculationSettings = {
  start: 5, currency: 'USD',
  parts: [{ question: 'course', values: { bread: 45, cake: 60.5 }, times: 'people' }, { question: 'extras', values: { lunch: 12 }, times: 'people' }, { question: 'member', each: -10 }],
}
const total: Question = { id: 'total', type: 'calculation', label: 'Total', settings: settings as never }
const form: FormDefinition = { pages: [{ id: 'p1', questions: [course, extras, people, member, total] }, { id: 'p2', questions: [{ id: 'why', type: 'shortText', label: 'Why so much?', showWhen: { match: 'all', conditions: [{ question: 'total', operator: 'atLeast', value: 100 }] } }] }] }
const sum = (answers: object) => evaluateForm(form, answers, types).answers.total

describe('calculating', () => {
  it('adds up choices, numbers and boxes, and multiplies', () => {
    expect(sum({})).toBe(5)
    expect(sum({ course: 'bread' })).toBe(50)
    expect(sum({ course: 'cake', people: 2, extras: ['lunch', 'apron'], member: true })).toBe(5 + 121 + 24 - 10)
    expect(calculate({ parts: [{ question: 'n' }, { question: 'n', each: 0.5 }] }, { n: 3 })).toBe(4.5)
  })
  it('never believes a total that was sent, and counts no wrong or hidden answers', () => {
    expect(sum({ total: 1, course: 'bread' })).toBe(50)
    expect(sum({ course: 'bread', people: -3 })).toBe(50)
    expect(sum({ course: 'free' })).toBe(5)
    const hidden: FormDefinition = { pages: [{ id: 'p', questions: [member, { ...course, showWhen: { match: 'all', conditions: [{ question: 'member', operator: 'isChecked' }] } }, { ...total, settings: { parts: [{ question: 'course', values: { bread: 45 } }] } }] }] }
    expect(evaluateForm(hidden, { course: 'bread' }, types).answers.total).toBe(0)
  })
  it('decides about later questions', () => {
    expect(evaluateForm(form, { course: 'bread', people: 3 }, types).questions.has('why')).toBe(true)
    expect(evaluateForm(form, { course: 'bread', people: 1 }, types).questions.has('why')).toBe(false)
  })
  it('gets every ordinary price times a half right', () => {
    for (let cents = 1; cents < 10_000; cents += 7) for (const by of [0.5, 1.5, 2.5, 7.5]) {
      // Worked out in whole numbers: half a cent goes up.
      const exact = Math.round((cents * by * 10) / 10 + 1e-9) / 100
      expect([cents, by, calculate({ parts: [{ question: 'n', each: cents / 100 }] }, { n: by })]).toEqual([cents, by, exact])
    }
    expect(calculate({ decimals: 0, parts: [{ question: 'n', each: 0.35 }] }, { n: 90 })).toBe(32)
    expect(calculate({ parts: [{ question: 'n', each: 19.99 }], start: -10 }, { n: 2.5 })).toBe(39.98)
  })
  it('asks for no less than nothing, unless an editor wants it', () => {
    const bare: FormDefinition = { pages: [{ id: 'p', questions: [{ ...people, settings: {} }, { ...people, id: 'less', settings: { max: -1 } }, { id: 'sum', type: 'calculation', label: 'Sum' }] }] }
    const once = ops.setCalculation(bare, 'sum', { parts: [{ question: 'people', times: 'less' }] })
    expect(once.pages[0]!.questions.map(({ settings }) => settings?.min)).toEqual([0, undefined, undefined])
    const allowed = ops.updateSettings(once, 'people', { min: undefined })
    expect(ops.setCalculation(allowed, 'sum', { start: 5 }).pages[0]!.questions[0]!.settings?.min).toBeUndefined()
  })
  it('rounds like a cashier and refuses numbers without end', () => {
    const one = (each: number, decimals?: number) => calculate({ parts: [{ question: 'n', each }], decimals }, { n: 1 })
    expect([one(1.005), one(-1.005), one(0.1 + 0.2), one(2.5, 0), one(1e-9), one(123456789.125)]).toEqual([1.01, -1.01, 0.3, 3, 0, 123456789.13])
    expect(Object.is(one(-0.001), 0)).toBe(true)
    expect(calculate({ parts: [{ question: 'n', each: 1e11 }] }, { n: 1e11 })).toBeUndefined()
    // Yen have no cents.
    expect(calculate({ parts: [{ question: 'n', each: 1.5 }], currency: 'JPY' }, { n: 1 })).toBe(2)
  })
  it('reads well', () => {
    const say = (value: number, more: CalculationSettings, locale = 'en') => formatAnswer(types.get('calculation'), value, more as never, locale)
    expect(say(1234.5, { currency: 'USD' })).toBe('$1,234.50')
    expect(say(12, { unit: 'points' })).toBe('12 points')
    expect(say(12.5, { decimals: 0, unit: { en: 'points', de: 'Punkte' } }, 'de')).toBe('13 Punkte')
  })
  it('shows a result with what comes after it, one question at a time', () => {
    const single: FormDefinition = { ...form, design: { background: '#ffffff', text: '#111111', accent: '#0000ff', display: 'question' }, pages: [{ id: 'p', questions: [people, total, member] }] }
    expect(getSteps(single, evaluateForm(single, {}, types)).map(({ questions }) => questions.map(({ id }) => id))).toEqual([['people'], ['total', 'member']])
  })
})

describe('checking a calculation', () => {
  const problems = (change: Partial<Question>, before: Question[] = [course, extras, people, member]) => validateDefinition({ pages: [{ id: 'p', questions: [...before, { ...total, ...change }] }] }).map(({ message }) => message).join(' ')
  const parts = (...all: object[]) => ({ settings: { parts: all } as never })
  it('accepts what works', () => {
    expect(validateDefinition(form)).toEqual([])
    expect(problems({ hidden: true })).toBe('')
  })
  it.each([
    ['nothing to add up', { settings: {} }, /at least one question/],
    ['a question that comes later or is gone', parts({ question: 'later' }), /does not come before/],
    ['itself', parts({ question: 'total' }), /does not come before/],
    ['a choice that is gone', parts({ question: 'course', values: { pie: 1 } }), /a choice that is gone/],
    ['multiplying by a choice', parts({ question: 'people', times: 'course' }), /can’t calculate/],
    ['no number', parts({ question: 'people', each: Infinity }), /not a number/],
    ['more in a part', parts({ question: 'people', formula: 'x' }), /unknown property/],
    ['a wrong currency', { settings: { ...settings, currency: 'usd' } as never }, /currency code/],
    ['a link', { link: 'total' }, /A link can’t answer/],
    ['a required result', { required: true }, /can’t be required/],
  ])('refuses %s', (_, change, message) => expect(problems(change as Partial<Question>)).toMatch(message))
  it('keeps the result as private as the answers in it', () => {
    const before = [{ ...course, restricted: true }, extras, people, member]
    expect(problems({}, before)).toMatch(/only some people may see/)
    expect(problems({ restricted: true }, before)).toBe('')
    expect(problems({}, [course, extras, { ...people, restricted: true }, member])).toMatch(/only some people may see/)
  })
  it('refuses a form that asks nothing', () => {
    expect(validateDefinition({ pages: [{ id: 'p', questions: [total] }] }).map(({ message }) => message).join(' ')).toMatch(/no questions that visitors can answer/)
  })
})

describe('editing around a calculation', () => {
  const partsIn = (definition: FormDefinition, id = 'total') => (ops.findQuestion(definition, id)!.question.settings as CalculationSettings).parts
  it('drops what is removed', () => {
    expect(partsIn(ops.removeQuestion(form, 'people', types))).toEqual([{ question: 'course', values: { bread: 45, cake: 60.5 } }, { question: 'extras', values: { lunch: 12 } }, { question: 'member', each: -10 }])
    expect(partsIn(ops.setChoices(form, 'course', [{ id: 'cake', label: 'Cake' }], types))![0]!.values).toEqual({ cake: 60.5 })
    expect(partsIn(ops.changeType(form, 'course', 'shortText', types, []))).toHaveLength(2)
    expect(validateDefinition(ops.removeQuestion(form, 'people', types))).toEqual([])
  })
  it('can’t come before what it uses', () => {
    expect(ops.moveQuestion(form, 'total', 'p1', 0)).toHaveProperty('blocked')
    expect(ops.moveQuestion(form, 'total', 'p2', 0)).toHaveProperty('definition')
  })
  it('follows the copies when its page is copied', () => {
    const { definition, id } = ops.duplicatePage(form, 'p1')
    const copy = ops.findPage(definition, id)!
    expect((copy.questions[4]!.settings as CalculationSettings).parts![0]).toMatchObject({ question: copy.questions[0]!.id, times: copy.questions[2]!.id })
    expect(validateDefinition(definition)).toEqual([])
  })
  it('gets as private as its questions, also through another calculation', () => {
    const two: FormDefinition = { pages: [{ id: 'p', questions: [course, extras, people, member, total, { id: 'double', type: 'calculation', label: 'Twice', settings: { parts: [{ question: 'total', each: 2 }] } }] }] }
    const next = ops.setRestricted(two, 'course', true, types)
    expect(next.pages[0]!.questions.filter(({ restricted }) => restricted).map(({ id }) => id)).toEqual(['course', 'total', 'double'])
    expect(validateDefinition(next)).toEqual([])
  })
})
