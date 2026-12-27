import { describe, expect, it } from 'vitest'
import { answersIn, mentionsPlace, validateFollowUps, writeEmail, type ActionInfo, type EmailFollowUp, type FormDefinition, type Question, type Rule } from '../../src/core/index.js'

const actions: ActionInfo[] = [{ name: 'crm', label: 'Send to the CRM', inputs: [
  { name: 'email', label: 'Email', required: true, types: ['email'] }, { name: 'day', label: 'Day', types: ['date'] },
] }]
const rule = (question: string, operator: string, value?: string, match: Rule['match'] = 'all'): Rule => ({ match, conditions: [{ question, operator, ...(value && { value }) } as Rule['conditions'][number]] })
const email = (extra: Partial<Question> = {}): Question => ({ id: 'email', type: 'email', label: 'Email', required: true, ...extra })
const form = (question: Question, page = {}): FormDefinition => ({ pages: [
  { id: 'p1', questions: [{ id: 'topic', type: 'shortText', label: 'Topic' }, { id: 'day', type: 'date', label: 'Day' }] },
  { id: 'p2', questions: [question], ...page },
] })
const issues = (definition: FormDefinition, inputs: Record<string, string>, when?: Rule) =>
  validateFollowUps([{ id: 'a', type: 'action', action: 'crm', inputs, ...(when && { when }) }], definition, undefined, actions).map(({ message }) => message)

describe('what an action needs', () => {
  it('takes a question every visitor answers', () => {
    expect(issues(form(email()), { email: 'email', day: 'day' })).toEqual([])
  })
  it.each([
    ['is optional', form(email({ required: false }))],
    ['is sometimes hidden', form(email({ showWhen: rule('topic', 'answered') }))],
    ['is on a page that is sometimes skipped', form(email(), { showWhen: rule('topic', 'answered') })],
  ])('refuses a needed question that %s', (_, definition) => {
    expect(issues(definition, { email: 'email' })).toEqual([expect.stringContaining('needs an answer every time')])
    expect(issues(definition, { email: 'email' }, rule('email', 'answered'))).toEqual([])
  })
  it('takes a question that is always there when the action runs', () => {
    const shown = rule('topic', 'is', 'wedding')
    const both: Rule = { match: 'all', conditions: [...shown.conditions, ...rule('day', 'answered').conditions] }
    const either: Rule = { ...both, match: 'any' }
    const ok = (when: Rule, question: Partial<Question>, page = {}) => !issues(form(email(question), page), { email: 'email' }, when).length
    expect(ok(shown, { showWhen: shown })).toBe(true)
    expect(ok(shown, {}, { showWhen: shown })).toBe(true)
    expect(ok(both, { showWhen: shown }, { showWhen: rule('day', 'answered') })).toBe(true)
    expect(ok(shown, { showWhen: either })).toBe(true)
    expect(ok(either, { showWhen: either })).toBe(true)
    expect(ok(shown, { showWhen: both })).toBe(false)
    expect(ok(either, { showWhen: shown })).toBe(false)
    expect(ok(either, { showWhen: both })).toBe(false)
    expect(ok(shown, { showWhen: shown }, { showWhen: rule('day', 'answered') })).toBe(false)
    expect(ok(rule('topic', 'is', 'party'), { showWhen: shown })).toBe(false)
    expect(ok(shown, { showWhen: shown, required: false })).toBe(false)
  })
  it('takes a rule that can only be true with an answer', () => {
    const optional = form(email({ required: false }))
    expect(issues(optional, { email: 'email' }, rule('email', 'contains', '@example.com'))).toEqual([])
    expect(issues(optional, { email: 'email' }, { match: 'any', conditions: [...rule('email', 'is', 'a@example.com').conditions, ...rule('email', 'is', 'b@example.com').conditions] })).toEqual([])
    expect(issues(optional, { email: 'email' }, rule('email', 'notAnswered'))).toHaveLength(1)
    // “Is not” never holds for an empty answer.
    expect(issues(optional, { email: 'email' }, rule('email', 'isNot', 'a@example.com'))).toEqual([])
  })
  it('refuses a rule that also holds without the answer', () => {
    const when: Rule = { match: 'any', conditions: [...rule('email', 'answered').conditions, ...rule('topic', 'answered').conditions] }
    expect(issues(form(email({ required: false })), { email: 'email' }, when)).toHaveLength(1)
  })
  it('refuses another kind of question', () => {
    expect(issues(form(email()), { email: 'email', day: 'topic' })).toEqual([expect.stringContaining('another kind of question')])
  })
})

describe('whether someone has a place', () => {
  const mail = (more: Partial<EmailFollowUp> = {}): EmailFollowUp => ({ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New: {{_place}}', message: 'Status: **{{ _place }}**', ...more })
  const [first, ...others] = form(email()).pages
  const choice = (places?: { max: number }): FormDefinition => ({ pages: [{ ...first!, questions: [...first!.questions, { id: 'c', type: 'radio', label: 'Course', settings: { choices: [{ id: 'a', label: 'A', ...(places && { places }) }, { id: 'b', label: 'B' }] } }] }, ...others] })
  const problems = (definition: FormDefinition, followUp = mail()) => validateFollowUps([followUp], definition).map(({ message }) => message)

  it('goes into the subject and the message, and is no answer', () => {
    const { subject, text, html } = writeEmail(mail(), [], { place: () => 'Sur la liste d’attente' })
    expect([subject, text]).toEqual(['New: Sur la liste d’attente', 'Status: Sur la liste d’attente'])
    expect(html).toContain('<strong>Sur la liste d’attente</strong>')
    expect(answersIn(mail())).toEqual(new Set())
    expect(writeEmail(mail(), []).subject).toBe('New:')
  })
  it('can only be published when something can be full', () => {
    const problem = ['Follow-up 1: the text says whether someone has a place, but this form no longer limits its places.']
    expect(problems(choice())).toEqual(problem)
    expect(problems(choice(), mail({ message: 'Hello' }))).toEqual(problem)
    expect(problems(choice({ max: 3 }))).toEqual([])
    expect(problems({ ...choice(), places: { max: 3 } })).toEqual([])
  })
  it('is found in any language of the text', () => {
    expect(mentionsPlace(mail({ subject: 'New', message: { en: 'Hello', de: '{{_place}}' } }))).toBe(true)
    expect(mentionsPlace(mail({ subject: 'New', message: '{{answers}} {{place}}' }))).toBe(false)
  })
})
