import { describe, expect, it } from 'vitest'
import {
  createQuestionTypes, defaultMessages, defaultQuestionTypes, errorMessage, evaluateForm, formatAnswer, OPERATORS, resolveText, validateDefinition,
  type Condition, type FormDefinition, type Question, type QuestionType,
} from '../../src/core/index.js'

const choices = ['red', 'green', 'blue'].map((id) => ({ id, label: id }))
const q = (id: string, type: string, extra: Partial<Question> = {}): Question => ({ id, type, label: id, ...extra })
const form = (...questions: Question[]): FormDefinition => ({ pages: [{ id: 'p1', questions }] })
const when = (question: string, operator: Condition['operator'], value?: Condition['value']) =>
  ({ match: 'all' as const, conditions: [{ question, operator, ...(value !== undefined && { value }) }] })
/** Checks one answer: its stored value, or the error code. */
const check = (type: string, value: unknown, settings?: Record<string, unknown>) => {
  const { answers, errors } = evaluateForm(form(q('a', type, { settings })), { a: value })
  return errors.a ? `error: ${errors.a.code}` : answers.a
}
const messages = (definition: unknown) => validateDefinition(definition).map(({ message }) => message).join(' ')

describe('answers', () => {
  it.each([
    ['shortText', '  Ada  ', 'Ada'],
    ['shortText', 'two\nlines', 'error: invalid'],
    ['shortText', 'x'.repeat(501), 'error: tooLong'],
    ['shortText', 42, 'error: invalid'],
    ['shortText', 'nul\0', 'error: invalid'],
    ['shortText', 'half \ud83d', 'error: invalid'],
    ['longText', 'two\nlines 😀', 'two\nlines 😀'],
    ['email', ' ada@example.com ', 'ada@example.com'],
    ['email', 'ada@example', 'error: email'],
    ['email', 'a@b.com,c@d.com', 'error: email'],
    ['email', 'jane..smith@example.com', 'error: email'],
    ['email', '.jane@example.com', 'error: email'],
    ['email', 'jane.@example.com', 'error: email'],
    ['email', 'jane.smith@example.com', 'jane.smith@example.com'],
    ['email', 'ada@example.com\nBcc: x@y.com', 'error: email'],
    ["email", "pat.o'brien@example.com", "pat.o'brien@example.com"],
    ['phone', '+43 (1) 234-5678', '+43 (1) 234-5678'],
    ['phone', '555-0100 ext. 12', '555-0100 ext. 12'],
    ['phone', 'call me', 'error: phone'],
    ['url', 'https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['url', 'javascript:alert(1)', 'error: url'],
    ['number', 0, 0],
    ['number', '5', 'error: number'],
    ['number', NaN, 'error: number'],
    ['date', '2024-02-29', '2024-02-29'],
    ['date', '2023-02-29', 'error: date'],
    ['time', '23:59', '23:59'],
    ['time', '24:00', 'error: time'],
    ['checkbox', undefined, false],
    ['checkbox', 'yes', 'error: invalid'],
  ])('%s: %j is read as %j', (type, value, expected) => expect(check(type, value)).toEqual(expected))

  it.each([
    ['radio', 'red', {}, 'red'],
    ['radio', 'pink', {}, 'error: notAChoice'],
    ['radio', ['red'], {}, 'error: notAChoice'],
    ['checkboxes', ['blue', 'red'], {}, ['blue', 'red']],
    ['checkboxes', ['red', 'red'], {}, 'error: notAChoice'],
    ['checkboxes', ['red', 'constructor'], {}, 'error: notAChoice'],
    ['checkboxes', ['red'], { min: 2 }, 'error: tooFew'],
    ['checkboxes', ['red', 'blue'], { max: 1 }, 'error: tooMany'],
  ])('%s: %j with %j is read as %j', (type, value, extra, expected) => expect(check(type, value, { choices, ...extra })).toEqual(expected))

  it('reads limits, addresses and required questions', () => {
    expect(check('number', 1.5, { integer: true })).toBe('error: notWhole')
    expect(check('number', 11, { max: 10 })).toBe('error: tooLarge')
    expect(check('date', '2026-01-01', { min: '2026-02-01' })).toBe('error: tooEarly')
    expect(check('address', { line1: ' 1 Main St ', city: 'Wien', country: 'AT', extra: 'x' })).toEqual({ line1: '1 Main St', city: 'Wien', country: 'AT' })
    expect(check('address', { line1: '1 Main St' })).toBe('error: addressIncomplete')
    const required = form(q('name', 'shortText', { required: true }), q('ok', 'checkbox', { required: true }), q('n', 'number', { required: true }))
    expect(evaluateForm(required, { name: '   ', n: 0 }).errors).toEqual({ name: { code: 'required' }, ok: { code: 'mustBeChecked' } })
  })

  it.each([null, 'text', [], 7, undefined])('treats %j as no answers', (input) => {
    expect(evaluateForm(form(q('a', 'shortText')), input).answers).toEqual({})
  })

  it('ignores inherited and unknown keys', () => {
    const input = Object.assign(Object.create({ a: 'inherited' }), { other: 'x', ['__proto__x']: 1 })
    expect(evaluateForm(form(q('a', 'shortText')), input).answers).toEqual({})
    const hostile = JSON.parse('{"__proto__":{"a":"polluted"}}')
    expect(evaluateForm(form(q('a', 'shortText')), hostile).answers).toEqual({})
    expect(({} as any).a).toBeUndefined()
  })

  it('keeps names with a meaning of their own free, and choices apart', () => {
    for (const id of ['answers', 'welcome', 'confirmation', 'encrypted']) expect(validateDefinition(form(q(id, 'shortText'))), id).toMatchObject([{ message: expect.stringContaining('meaning of its own') }])
    const twins = [{ id: 'a', label: 'One' }, { id: 'A', label: 'Two' }]
    expect(validateDefinition(form(q('x', 'radio', { settings: { choices: twins } })))).toHaveLength(1)
  })

  it('has an English message for every error a built-in type can give', () => {
    const codes = ['required', 'mustBeChecked', 'invalid', 'tooLong', 'tooShort', 'email', 'phone', 'url', 'number', 'notWhole', 'tooSmall', 'tooLarge',
      'date', 'tooEarly', 'tooLate', 'time', 'notAChoice', 'tooFew', 'tooMany', 'addressIncomplete',
      'fileType', 'fileTooLarge', 'fileEmpty', 'fileContent', 'fileFailed', 'fileTooOften', 'fileUploading', 'fileMissing', 'tooManyFiles', 'choiceFull', 'choiceGone', 'choiceChanged', 'placesLeft', 'notEnoughPlaces', 'amountTooSmall', 'amountTooLarge']
    expect(Object.keys(defaultMessages).sort()).toEqual(codes.sort())
    expect(errorMessage({ code: 'tooLong', limit: 20 })).toBe('Use 20 characters or fewer.')
    expect(errorMessage({ code: 'required' }, { required: 'Pflichtfeld' })).toBe('Pflichtfeld')
  })
})

describe('rules', () => {
  const shows = (source: Question, answer: unknown, operator: Condition['operator'], value?: Condition['value']) => {
    const definition = form(source, q('b', 'shortText', { showWhen: when(source.id, operator, value) }))
    expect(validateDefinition(definition)).toEqual([])
    return evaluateForm(definition, { a: answer }).questions.has('b')
  }
  it.each<[string, unknown, Condition['operator'], Condition['value'] | undefined, boolean]>([
    ['shortText', 'Hi', 'answered', undefined, true],
    ['shortText', ' ', 'answered', undefined, false],
    ['shortText', undefined, 'notAnswered', undefined, true],
    ['shortText', 'YES ', 'is', 'yes', true],
    ['shortText', undefined, 'isNot', 'yes', false],
    ['shortText', 'Say Yes', 'contains', 'yes', true],
    ['number', 0, 'answered', undefined, true],
    ['number', 5, 'atLeast', 5, true],
    ['number', 5, 'greaterThan', 5, false],
    ['number', 5, 'lessThan', 6, true],
    ['number', 5, 'atMost', 4, false],
    ['date', '2026-05-01', 'before', '2026-06-01', true],
    ['time', '09:00', 'after', '08:30', true],
    ['radio', 'red', 'is', 'red', true],
    ['radio', 'red', 'isNot', 'blue', true],
    ['radio', 'red', 'isAnyOf', ['blue', 'red'], true],
    ['checkboxes', ['red', 'blue'], 'includes', 'red', true],
    ['checkboxes', ['red'], 'excludes', 'blue', true],
    ['checkboxes', ['red'], 'includesAny', ['blue', 'green'], false],
    ['checkbox', undefined, 'isNotChecked', undefined, true],
    ['checkbox', true, 'isChecked', undefined, true],
  ])('%s %j %s %j → %s', (type, answer, operator, value, expected) => {
    const settings = type === 'radio' || type === 'checkboxes' ? { choices } : undefined
    expect(shows(q('a', type, { settings }), answer, operator, value)).toBe(expected)
  })

  it('leaves out answers to hidden questions, all the way down a chain', () => {
    const definition = form(
      q('a', 'checkbox'),
      q('b', 'shortText', { required: true, showWhen: when('a', 'isChecked') }),
      q('c', 'shortText', { required: true, showWhen: when('b', 'answered') }),
    )
    expect(evaluateForm(definition, { a: false, b: 'sneaky', c: 'sneaky' })).toMatchObject({ answers: { a: false }, errors: {} })
    expect(evaluateForm(definition, { a: true, b: 'x' }).errors).toEqual({ c: { code: 'required' } })
  })

  it('never fires on an answer that failed its check, even "not answered"', () => {
    for (const operator of ['answered', 'notAnswered'] as const) {
      const definition = form(q('a', 'email'), q('b', 'shortText', { required: true, showWhen: when('a', operator) }))
      expect(evaluateForm(definition, { a: 'nope' }).questions.has('b')).toBe(false)
    }
  })

  it('combines conditions and hides whole pages', () => {
    const definition: FormDefinition = { pages: [
      { id: 'p1', questions: [q('a', 'checkbox'), q('b', 'checkbox')] },
      { id: 'p2', showWhen: { match: 'any', conditions: [{ question: 'a', operator: 'isChecked' }, { question: 'b', operator: 'isChecked' }] }, questions: [q('c', 'shortText', { required: true })] },
      { id: 'p3', showWhen: { match: 'all', conditions: [{ question: 'a', operator: 'isChecked' }, { question: 'b', operator: 'isChecked' }] }, questions: [q('d', 'shortText')] },
    ] }
    expect(validateDefinition(definition)).toEqual([])
    expect([...evaluateForm(definition, {}).pages]).toEqual(['p1'])
    expect(evaluateForm(definition, {}).errors).toEqual({})
    expect([...evaluateForm(definition, { b: true }).pages]).toEqual(['p1', 'p2'])
    expect([...evaluateForm(definition, { a: true, b: true }).pages]).toEqual(['p1', 'p2', 'p3'])
  })

  it('handles every operator it offers', () => {
    const wanted: Record<string, unknown> = { text: 'x', number: 1, date: '2026-01-01', choice: 'red', choices: 'red' }
    const sample: Record<string, [string, unknown]> = {
      text: ['shortText', 'x'], number: ['number', 1], date: ['date', '2026-01-01'], choice: ['radio', 'red'], choices: ['checkboxes', ['red']], boolean: ['checkbox', true], other: ['address', { line1: 'a', city: 'b', country: 'AT' }],
    }
    for (const [kind, operators] of Object.entries(OPERATORS)) for (const operator of operators) {
      const [type, answer] = sample[kind]!
      const list = operator === 'isAnyOf' || operator === 'includesAny'
      const none = ['answered', 'notAnswered', 'isChecked', 'isNotChecked'].includes(operator)
      const value = none ? undefined : list ? ['red'] : wanted[kind]
      const settings = kind.startsWith('choice') ? { choices } : undefined
      const negative = ['notAnswered', 'isNot', 'excludes', 'isNotChecked', 'greaterThan', 'lessThan', 'before', 'after'].includes(operator)
      expect([kind, operator, shows(q('a', type, { settings }), answer, operator, value as Condition['value'])]).toEqual([kind, operator, !negative])
    }
  })
})

describe('publishing checks', () => {
  it.each<[string, unknown, string]>([
    ['nothing', undefined, 'no pages'],
    ['no questions', form(), 'no questions'],
    ['only a statement', form(q('a', 'statement')), 'no questions'],
    ['a repeated id', form(q('a', 'shortText'), q('a', 'shortText')), 'used twice'],
    ['an id every object has', form(q('constructor', 'shortText')), 'no valid id'],
    ['an unknown type', form(q('a', 'hologram')), 'no question type "hologram"'],
    ['an empty label', form(q('a', 'shortText', { label: { en: ' ' } })), 'label is empty'],
    ['a misspelled rule', form({ ...q('a', 'shortText'), showwhen: {} } as Question), 'Unknown property "showwhen"'],
    ['an unknown setting', form(q('a', 'shortText', { settings: { colour: 'red' } })), 'Unknown property "colour"'],
    ['no choices', form(q('a', 'radio')), 'needs at least one choice'],
    ['a repeated choice', form(q('a', 'radio', { settings: { choices: [choices[0], choices[0]] } })), 'choice id "red" twice'],
    ['limits the wrong way round', form(q('a', 'number', { settings: { min: 5, max: 1 } })), 'min is above max'],
    ['a rule that looks ahead', form(q('a', 'shortText', { showWhen: when('b', 'answered') }), q('b', 'shortText')), 'does not come before'],
    ['a rule about itself', form(q('a', 'shortText', { showWhen: when('a', 'answered') })), 'does not come before'],
    ['the wrong operator', form(q('a', 'number'), q('b', 'shortText', { showWhen: when('a', 'contains', 'x') })), 'does not work with that question'],
    ['a deleted choice in a rule', form(q('a', 'radio', { settings: { choices } }), q('b', 'shortText', { showWhen: when('a', 'is', 'pink') })), 'cannot have'],
    ['a rule without conditions', form(q('a', 'shortText'), q('b', 'shortText', { showWhen: { match: 'all', conditions: [] } })), 'not complete'],
    ['text the database refuses', form(q('a', 'shortText', { label: 'x\0' })), 'cannot be stored'],
  ])('refuses %s', (_, definition, message) => expect(messages(definition)).toContain(message))

  it('survives any JSON', () => {
    for (const junk of [null, 1, 'x', [], {}, { pages: {} }, { pages: [null, 1, { questions: [null, 'x', { id: {}, type: {}, label: 1, settings: [] }] }] },
      { pages: [{ id: 'p', showWhen: { match: 'all', conditions: [null, { question: {} }] }, questions: [q('a', 'radio', { settings: { choices: [null, 3] } as never }), q('b', 'shortText', { showWhen: when('a', 'is', 'x') })] }] }]) {
      expect(validateDefinition(junk).length).toBeGreaterThan(0)
    }
  })

  it('says where each problem is', () => {
    expect(validateDefinition(form(q('a', 'shortText'), q('b', 'radio', { settings: { choices: [] } })))).toEqual([
      { path: ['pages', 0, 'questions', 1, 'settings', 'choices'], id: 'b', message: 'choices needs at least one choice.' },
    ])
  })
})

describe('extending and reading', () => {
  it('runs a custom question type like a built-in one', () => {
    const seats: QuestionType<number, { rows: number }> = {
      name: 'seat', kind: 'number',
      settings: { rows: (value) => (Number.isInteger(value) ? undefined : 'must be a whole number') },
      parse: (value, { rows }) => (Number.isInteger(value) && (value as number) <= rows ? { value: value as number } : { error: { code: 'noSuchRow' } }),
      format: (value) => `Row ${value}`,
    }
    const types = createQuestionTypes([seats])
    const definition = form(q('a', 'seat', { settings: { rows: 9 } }), q('b', 'shortText', { showWhen: when('a', 'atLeast', 5) }))
    expect(validateDefinition(definition, types)).toEqual([])
    expect(validateDefinition(definition)).not.toEqual([])
    expect(evaluateForm(definition, { a: 6, b: 'x' }, types).answers).toEqual({ a: 6, b: 'x' })
    expect(evaluateForm(definition, { a: 10 }, types).errors).toEqual({ a: { code: 'noSuchRow' } })
    expect(formatAnswer(types.get('seat'), 6)).toBe('Row 6')
  })

  it('picks texts by language and shows choices by their label', () => {
    const label = { en: 'Red', de: 'Rot' }
    expect([resolveText(label, 'de-AT'), resolveText(label, 'fr', 'en'), resolveText(label), resolveText(undefined)]).toEqual(['Rot', 'Red', 'Red', ''])
    const settings = { choices: [{ id: 'red', label }, { id: 'blue', label: 'Blue' }] }
    expect(formatAnswer(defaultQuestionTypes.get('checkboxes'), ['red', 'blue'], settings, 'de')).toBe('Rot, Blue')
    expect(formatAnswer(defaultQuestionTypes.get('address'), { line1: '1 Main St', city: 'Wien', postalCode: '1010', country: 'AT' })).toBe('1 Main St, 1010 Wien, AT')
  })
})
