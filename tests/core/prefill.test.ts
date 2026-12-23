import { expect, it } from 'vitest'
import { answersFrom, defaultQuestionTypes as types, evaluateForm, getSteps, givenIn, linkWith, validateDefinition, type FormDefinition, type Question } from '../../src/core/index.js'
import * as ops from '../../src/builder/ops.js'

const choices = [{ id: 'c1', label: { en: 'Bread', de: 'Brot, dunkel' } }, { id: 'c2', label: 'Cake' }]
const questions: Question[] = [
  { id: 'name', type: 'shortText', label: 'Name', link: 'name' },
  { id: 'course', type: 'radio', label: 'Course', link: 'course', hidden: true, settings: { choices } },
  { id: 'days', type: 'checkboxes', label: 'Days', link: 'days', settings: { choices } },
  { id: 'people', type: 'number', label: 'People', link: 'people', settings: { min: 1, max: 4 } },
  { id: 'when', type: 'date', label: 'When', link: 'when' },
  { id: 'private', type: 'shortText', label: 'Not for links' },
]
const form: FormDefinition = { pages: [{ id: 'p', questions }] }
const from = (search: string) => answersFrom(form, types, givenIn(form, search))

it('reads only what an editor gave a name, and only what a visitor could have answered', () => {
  expect(from('?name=Ana&course=c1&days=c1&days=cake&people=2&when=2026-12-24&private=x&page=3')).toEqual({ name: 'Ana', course: 'c1', days: ['c1', 'c2'], people: 2, when: '2026-12-24' })
  expect(from('?course=BREAD&days=brot,%20dunkel')).toEqual({ course: 'c1', days: ['c1'] })
  expect(from('?days=bread,cake,pie')).toEqual({ days: ['c1', 'c2'] })
  for (const bad of ['?people=9', '?people=', '?people=two', '?course=pie', '?when=tomorrow', `?name=${'x'.repeat(5000)}`, '?name=%00', '?days=', '?NAME=Ana']) expect(from(bad), bad).toEqual({})
  // From code, where anything can come.
  for (const given of [{ name: {} }, { name: null }, { days: [{}, null] }, { course: ['c1', 'c2'] }]) expect(() => answersFrom(form, types, given)).not.toThrow()
  expect(answersFrom(form, types, { people: 2, days: ['c1'] })).toEqual({ people: 2, days: ['c1'] })
  expect(answersFrom({ pages: [{ id: 'p', questions: [{ id: 'a', type: 'shortText', label: 'A', link: 'constructor' }] }] }, types, {})).toEqual({})
})

it('writes a link that reads back the same', () => {
  const given = { name: 'Ana & Bo?', days: ['c1', 'c2'], people: '', course: 'c2' }
  expect(from(`?${linkWith(given)}`)).toEqual({ name: 'Ana & Bo?', days: ['c1', 'c2'], course: 'c2' })
})

it('uses a hidden answer for rules, never shows it, and never stops a visitor with it', () => {
  const withRule: FormDefinition = { pages: [
    { id: 'p0', questions: [questions[1]!] },
    { id: 'p1', questions: [{ id: 'flour', type: 'shortText', label: 'Flour', showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'is', value: 'c1' }] } }, questions[0]!] },
  ] }
  const seen = evaluateForm(withRule, { course: 'c1' }, types)
  expect(getSteps(withRule, seen).map((step) => step.questions.map(({ id }) => id))).toEqual([['flour', 'name']])
  expect(seen.answers).toEqual({ course: 'c1' })
  expect(evaluateForm(withRule, { course: 'gone' }, types)).toMatchObject({ answers: {}, errors: {} })
  expect(evaluateForm(withRule, { course: 'c1' }, types, () => ({ code: 'invalid' })).errors).toEqual({})
})

it('refuses names and combinations that can’t work', () => {
  const problems = (...changes: Partial<Question>[]) => validateDefinition({ pages: [{ id: 'p', questions: [{ id: 'q', type: 'shortText', label: 'Q' }, ...changes.map((change, index) => ({ id: `q${index}`, type: 'shortText', label: 'Q', ...change }))] }] }).map(({ message }) => message)
  expect(validateDefinition(form)).toEqual([])
  expect(problems({ link: 'a b' })[0]).toMatch(/starts with a letter/)
  expect(problems({ link: 'constructor' })).toHaveLength(1)
  expect(problems({ link: 'a' }, { link: 'A' })[0]).toMatch(/uses the name/)
  expect(problems({ hidden: true })[0]).toMatch(/needs a name/)
  expect(problems({ hidden: true, link: 'a', required: true })[0]).toMatch(/can’t be required/)
  // Nobody agrees to anything by opening a link.
  expect(problems({ type: 'checkbox', link: 'agree' })[0]).toMatch(/can’t answer this kind/)
  expect(validateDefinition({ pages: [{ id: 'p', questions: [questions[1]] }] }).map(({ message }) => message)).toEqual(['The form has no questions that visitors can answer.'])
})

it('keeps names apart while editing', () => {
  expect(ops.freeLinkName(form, 'Which “Course” für dich?')).toBe('which-course-fur-dich')
  expect(ops.freeLinkName(form, 'Name')).toBe('name-2')
  expect(ops.freeLinkName(form, '日本語')).toBe('answer')
  const copy = ops.duplicateQuestion(form, 'course')
  expect(ops.findQuestion(copy.definition, copy.id)!.question).not.toHaveProperty('link')
  expect(validateDefinition(copy.definition)).toEqual([])
  const box = ops.findQuestion(ops.changeType(form, 'course', 'checkbox', types, ['A']), 'course')!.question
  expect(box).not.toHaveProperty('hidden')
})
