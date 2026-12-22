import { describe, expect, it } from 'vitest'
import * as ops from '../../src/builder/ops.js'
import { defaultQuestionTypes as types, validateDefinition, type FormDefinition, type Question } from '../../src/core/index.js'
import { templates } from '../../src/templates/index.js'

const choice = (...ids: string[]) => ({ choices: ids.map((id) => ({ id, label: id })) })
const base: FormDefinition = { pages: [
  { id: 'p1', title: 'One', questions: [
    { id: 'name', type: 'shortText', label: 'Name' },
    { id: 'pets', type: 'radio', label: 'Pets?', settings: choice('yes', 'no', 'maybe') },
    { id: 'which', type: 'shortText', label: 'Which?', showWhen: { match: 'all', conditions: [{ question: 'pets', operator: 'isAnyOf', value: ['yes', 'maybe'] }] } },
  ] },
  { id: 'p2', title: 'Two', showWhen: { match: 'any', conditions: [{ question: 'pets', operator: 'is', value: 'yes' }, { question: 'name', operator: 'answered' }] }, questions: [{ id: 'vet', type: 'shortText', label: 'Vet' }] },
] }
const ids = (definition: FormDefinition) => definition.pages.map(({ questions }) => questions.map(({ id }) => id))
const done = (moved: ops.Moved | undefined) => { if (!moved || 'blocked' in moved) throw new Error('was blocked'); return moved.definition }
const find = (definition: FormDefinition, id: string) => ops.findQuestion(definition, id)?.question as Question

describe('moving', () => {
  it('moves within a page, to another page and one step at a time', () => {
    expect(ids(done(ops.moveQuestion(base, 'name', 'p1', 2)))).toEqual([['pets', 'which', 'name'], ['vet']])
    expect(ids(done(ops.moveQuestion(base, 'which', 'p2', 1)))).toEqual([['name', 'pets'], ['vet', 'which']])
    expect(ids(done(ops.stepQuestion(base, 'which', 1)))).toEqual([['name', 'pets'], ['which', 'vet']])
    expect(ids(done(ops.stepQuestion(base, 'vet', -1)))).toEqual([['name', 'pets', 'which', 'vet'], []])
    expect(ops.stepQuestion(base, 'name', -1)).toBeUndefined()
  })
  it('refuses to put a question after something that depends on it', () => {
    expect(ops.moveQuestion(base, 'pets', 'p1', 2)).toEqual({ blocked: { question: 'Pets?', target: 'Which?', targetIsPage: false } })
    expect(ops.moveQuestion(base, 'which', 'p1', 0)).toMatchObject({ blocked: { question: 'Pets?' } })
    expect(ops.moveQuestion(base, 'name', 'p2', 0)).toEqual({ blocked: { question: 'Name', target: 'Two', targetIsPage: true } })
    expect(ops.movePage(base, 'p2', 0)).toMatchObject({ blocked: { target: 'Two' } })
  })
})

describe('rules follow every change', () => {
  it('drops only the conditions that can no longer work', () => {
    const removed = ops.removeQuestion(base, 'pets', types)
    expect(find(removed, 'which').showWhen).toBeUndefined()
    expect(removed.pages[1]!.showWhen!.conditions).toEqual([{ question: 'name', operator: 'answered' }])

    const fewer = ops.setChoices(base, 'pets', choice('no', 'maybe').choices, types)
    expect(find(fewer, 'which').showWhen!.conditions[0]!.value).toEqual(['maybe'])
    expect(fewer.pages[1]!.showWhen!.conditions).toHaveLength(1)
  })
  it('leaves unfinished conditions about other questions alone', () => {
    const draft = structuredClone(base)
    draft.pages[1]!.showWhen!.conditions[1] = { question: 'name', operator: 'is', value: '' }
    const more = [...choice('yes', 'no', 'maybe').choices, { id: 'new', label: '' }]
    expect(ops.setChoices(draft, 'pets', more, types).pages[1]!.showWhen).toEqual(draft.pages[1]!.showWhen)
    expect(ops.setChoices(draft, 'pets', choice('no').choices, types).pages[1]!.showWhen!.conditions).toEqual([{ question: 'name', operator: 'is', value: '' }])
  })
  it('keeps choices between types that have them, and drops rules that stop fitting', () => {
    const dropdown = ops.changeType(base, 'pets', 'dropdown', types, ['A'])
    expect(find(dropdown, 'pets').settings).toEqual(choice('yes', 'no', 'maybe'))
    expect(find(dropdown, 'which').showWhen).toBeDefined()
    const number = ops.changeType(base, 'pets', 'number', types, ['A'])
    expect(find(number, 'pets').settings).toBeUndefined()
    expect(find(number, 'which').showWhen).toBeUndefined()
    expect(find(ops.changeType(base, 'name', 'radio', types, ['A', 'B']), 'name').settings!.choices).toHaveLength(2)
  })
  it('copies a page so that its rules point at the copies', () => {
    const { definition, id } = ops.duplicatePage(base, 'p1')
    const copy = ops.findPage(definition, id)!
    expect(copy.questions[2]!.showWhen!.conditions[0]!.question).toBe(copy.questions[1]!.id)
    expect(copy.questions[1]!.id).not.toBe('pets')
  })
  it('offers only earlier questions', () => {
    const offered = (target: string) => ops.earlierQuestions(base, target, types).map(({ id }) => id)
    expect(offered('name')).toEqual([])
    expect(offered('which')).toEqual(['name', 'pets'])
    expect(offered('p2')).toEqual(['name', 'pets', 'which'])
    expect(ops.dependents(base, 'pets').map(({ id }) => id)).toEqual(['which', 'p2'])
  })
})

it('no series of changes makes a form that can’t be published', () => {
  // A fixed seed: a failure can be repeated.
  let seed = 7
  const random = (max: number) => (seed = (seed * 16807) % 2147483647) % max
  const kinds = ['shortText', 'number', 'date', 'radio', 'checkboxes', 'dropdown', 'checkbox', 'rating', 'address', 'statement']
  for (const { definition: start } of templates) {
    let definition = start
    for (let i = 0; i < 250; i++) {
      const all = ops.listQuestions(definition)
      const one = all[random(all.length)]
      const page = definition.pages[random(definition.pages.length)]!
      const before = JSON.stringify(definition)
      const was = definition
      const move = (moved: ops.Moved | undefined) => { if (moved && !('blocked' in moved)) definition = moved.definition }
      switch (random(9)) {
        case 0: definition = ops.addQuestion(definition, ops.startQuestion(kinds[random(kinds.length)]!, 'New', ['A', 'B']), page.id, random(page.questions.length + 1)); break
        case 1: if (one && all.length > 3) definition = ops.removeQuestion(definition, one.question.id, types); break
        case 2: if (one) definition = ops.changeType(definition, one.question.id, kinds[random(kinds.length)]!, types, ['A', 'B']); break
        case 3: if (one) definition = ops.duplicateQuestion(definition, one.question.id).definition; break
        case 4: if (one) move(ops.moveQuestion(definition, one.question.id, page.id, random(page.questions.length + 1))); break
        case 5: move(ops.movePage(definition, page.id, random(definition.pages.length))); break
        case 6: if (definition.pages.length > 2) definition = ops.removePage(definition, page.id, types); else definition = ops.duplicatePage(definition, page.id).definition; break
        case 7: if (one) {
          const source = ops.earlierQuestions(definition, one.question.id, types)
          if (source.length) definition = ops.updateQuestion(definition, one.question.id, { showWhen: { match: 'all', conditions: [ops.startCondition(source[random(source.length)]!, types)] } })
        } break
        case 8: if (one?.question.settings?.choices) definition = ops.setChoices(definition, one.question.id, (one.question.settings.choices as []).slice(random(2)).concat({ id: ops.newId('c'), label: 'C' } as never), types); break
      }
      expect(JSON.stringify(was)).toBe(before)
      const issues = validateDefinition(definition).map(({ message }) => message).filter((message) => !/no questions|up to/.test(message))
      expect(issues).toEqual([])
    }
  }
})

it('stores plain text until there is a second language', () => {
  expect(ops.writeText('Hi', 'Hello', 'en', 'en')).toBe('Hello')
  const both = ops.writeText('Hello', 'Hallo', 'de', 'en')
  expect(both).toEqual({ en: 'Hello', de: 'Hallo' })
  expect(ops.readText(both, 'de', 'en')).toEqual({ value: 'Hallo', hint: 'Hello' })
  expect(ops.readText('Hello', 'de', 'en')).toEqual({ value: '', hint: 'Hello' })
  expect(ops.writeText(both, '', 'de', 'en')).toBe('Hello')
  expect(ops.writeText('Hi', 'Yo', undefined, undefined)).toBe('Yo')
})
