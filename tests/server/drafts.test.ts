import { describe, expect, it, vi } from 'vitest'
import { builtInTypes, validateDefinition } from '../../src/core/index.js'
import { draftSchema, readDraft, type DraftArgs } from '../../src/server/drafts.js'
import { createSite } from './fixture.js'

const question = (id: string, type: string, label: string, more: object = {}) => ({ id, type, label, help: null, required: false, halfWidth: false, choices: [], min: null, max: null, showWhen: null, ...more })
const outline = (questions: object[], more: object = {}) => ({
  name: 'Spring cleanup', theme: 'orchard', oneQuestionAtATime: false, welcome: null, submitLabel: 'Count me in', thanks: { title: 'See you there', message: null },
  pages: [{ title: 'You', description: null, questions }], ...more,
})
const good = outline([
  question('name', 'shortText', 'Your name', { required: true }),
  question('shift', 'radio', 'Which shift?', { required: true, choices: ['Morning', 'Afternoon'] }),
  question('lunch', 'checkbox', 'I’d like lunch', { showWhen: { question: 'shift', operator: 'is', value: 'morning' } }),
  question('people', 'number', 'How many people?', { min: 1, max: 6 }),
  question('van', 'shortText', 'Do you have a van?', { showWhen: { question: 'people', operator: 'atLeast', value: '4' } }),
])

describe('readDraft', () => {
  it('turns an outline into a form that can be published', () => {
    const { name, definition, withoutRule } = readDraft(good)!
    expect(name).toBe('Spring cleanup')
    expect(withoutRule).toEqual([])
    expect(validateDefinition(definition)).toEqual([])
    expect(definition).toMatchObject({ submitLabel: 'Count me in', design: { background: '#eef6e6', display: 'page' }, confirmation: { title: 'See you there' } })
    expect(definition.pages[0]!.questions).toEqual([
      { id: 'name', type: 'shortText', label: 'Your name', required: true },
      { id: 'shift', type: 'radio', label: 'Which shift?', required: true, settings: { choices: [{ id: 'morning', label: 'Morning' }, { id: 'afternoon', label: 'Afternoon' }] } },
      { id: 'lunch', type: 'checkbox', label: 'I’d like lunch', showWhen: { match: 'all', conditions: [{ question: 'shift', operator: 'is', value: 'morning' }] } },
      { id: 'people', type: 'number', label: 'How many people?', settings: { min: 1, max: 6 } },
      { id: 'van', type: 'shortText', label: 'Do you have a van?', showWhen: { match: 'all', conditions: [{ question: 'people', operator: 'atLeast', value: 4 }] } },
    ])
  })

  it('reads text around the JSON too', () => {
    expect(readDraft(`Here it is:\n\`\`\`json\n${JSON.stringify(good)}\n\`\`\``)?.name).toBe('Spring cleanup')
  })

  it('leaves out what can’t work, and says which rules it dropped', () => {
    const draft = readDraft(outline([
      question('welcome', 'shortText', 'A name with a reserved id'), question('welcome', 'shortText', 'The same id again'),
      question('__proto__', 'shortText', 'Odd id'), question('топик', 'shortText', 'Тема'),
      question('pick', 'radio', 'No choices'), question('pic', 'image', 'A picture'), question('x', 'nonsense', 'Unknown'), question('empty', 'shortText', '  '),
      question('later', 'shortText', 'Looks ahead', { showWhen: { question: 'color', operator: 'is', value: 'Red' } }),
      question('color', 'checkboxes', 'Colors', { choices: ['Red', 'red', 'Red', '赤', ''], min: 1, max: 9 }),
      question('shade', 'shortText', 'Shade', { showWhen: { question: 'color', operator: 'is', value: 'Red' } }),
      question('why', 'shortText', 'Why red?', { showWhen: { question: 'color', operator: 'includesAny', value: 'RED' } }),
      question('stars', 'rating', 'Stars', { max: 100, required: true }), question('back', 'number', 'Backwards', { min: 5, max: 1 }),
    ]))!
    expect(validateDefinition(draft.definition)).toEqual([])
    const ids = draft.definition.pages[0]!.questions.map(({ id }) => id)
    expect(ids).toEqual(['question', 'question-2', 'proto', 'question-3', 'later', 'color', 'shade', 'why', 'stars', 'back'])
    expect(draft.withoutRule).toEqual(['later', 'shade'])
    expect(draft.leftOut).toEqual(['No choices', 'A picture', 'Unknown'])
    expect(draft.definition.pages[0]!.questions[7]!.showWhen!.conditions[0]!.value).toEqual(['red'])
  })

  it('finds the form between sentences with braces', () => {
    expect(readDraft(`Use {name} here. ${JSON.stringify({ ...good, name: 'A } in "it"' })} And {that} is all.`)?.name).toBe('A } in "it"')
  })

  it('goes by the text of a choice, and never by an id the model hasn’t seen', () => {
    const draft = readDraft(outline([question('age', 'radio', 'Age', { choices: ['< 18', '18', '> 18'] }), question('van', 'shortText', 'Van?', { showWhen: { question: 'age', operator: 'is', value: '18' } })]))!
    const [age, van] = draft.definition.pages[0]!.questions
    expect(van!.showWhen!.conditions[0]!.value).toBe((age!.settings!.choices as { id: string }[])[1]!.id)
  })

  it.each([['rating', { max: 11 }, 'atLeast', '9'], ['rating', { max: 5 }, 'is', '0'], ['number', { min: 1, max: 5 }, 'greaterThan', '5'], ['number', { min: 3 }, 'lessThan', '3'], ['number', {}, 'is', []], ['number', {}, 'is', { toString: 1 }]])('drops a rule that could never be true: %s %j %s %s', (type, limits, operator, value) => {
    expect(readDraft(outline([question('n', type, 'How many?', limits), question('why', 'shortText', 'Why?', { showWhen: { question: 'n', operator, value } })]))!.withoutRule).toEqual(['why'])
  })

  it('keeps only links the editor gave, and no label that nobody can see', () => {
    const given = outline([question('a', 'checkbox', 'I accept the [terms](https://example.com/terms)', { help: 'Or [ask](https://made-up.example)' }), question('b', 'shortText', '\u200b')])
    const [a, ...rest] = readDraft(given, 'Our terms are at https://example.com/terms.')!.definition.pages[0]!.questions
    expect([a!.label, a!.help, rest]).toEqual(['I accept the [terms](https://example.com/terms)', 'Or ask', []])
  })

  it('survives odd types', () => {
    expect(readDraft(outline([question('a', { toString: 1 } as never, 'Odd'), question('b', 'shortText', 'Fine')]))).toMatchObject({ leftOut: ['Odd'] })
  })

  it.each([undefined, null, '', 'Sorry, I can’t.', '{"pages":', [], {}, { pages: [] }, outline([]), outline([question('a', 'statement', 'Only a heading')]), { pages: { length: 3 } }])('is nothing for %j', (answer) => {
    expect(readDraft(answer)).toBeUndefined()
  })

  it('keeps to the limits of a form', () => {
    const many = readDraft(outline([], { pages: Array.from({ length: 80 }, () => ({ questions: Array.from({ length: 9 }, () => question('q', 'shortText', 'x'.repeat(5000))) })) }))!
    expect(validateDefinition(many.definition)).toEqual([])
    expect(many.definition.pages.flatMap(({ questions }) => questions)).toHaveLength(200)
    expect(many.leftOut).toHaveLength(80 * 9 - 200)
  })
})

it('has a schema every provider can use: everything required, nothing extra', () => {
  const walk = (node: any): void => {
    if (typeof node !== 'object' || node === null) return
    if (node.type === 'object') { expect(node.additionalProperties).toBe(false); expect(node.required).toEqual(Object.keys(node.properties)) }
    for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'maxItems', '$ref', 'nullable']) expect(node.type !== undefined && key in node).toBe(false)
    Object.values(node).forEach(walk)
  }
  walk(draftSchema)
  const types = (draftSchema as any).properties.pages.items.properties.questions.items.properties.type.enum as string[]
  expect(builtInTypes.map(({ name }) => name)).toEqual(expect.arrayContaining(types))
})

describe('the route', () => {
  it('gives the model what it needs, and the editor a form, without saving anything', async () => {
    const generate = vi.fn(async (_: DraftArgs) => JSON.stringify(good))
    const site = await createSite({ drafts: { generate, about: 'We are a parish in Ohio.' } })
    const { status, body } = await site.request('POST', '/forms/draft', { description: ' A cleanup in spring ' }, { as: site.tokens.editor })
    expect([status, body.ok, body.definition.pages[0].questions.length]).toEqual([200, true, 5])
    const args = generate.mock.calls[0]![0]
    expect(args.prompt).toBe('A cleanup in spring')
    expect(args.system).toContain('We are a parish in Ohio.')
    // What the editor typed is a description, and never part of the rules.
    expect(args.system).not.toContain('A cleanup in spring')
    expect((await site.payload.count({ collection: 'forms', overrideAccess: true } as never)).totalDocs).toBe(0)
    const { definition } = body
    expect((await site.createForm({ definition })).id).toBeDefined()
  })

  it('is only for people who can create forms, and never asks the model for anyone else', async () => {
    const generate = vi.fn(async () => good)
    const site = await createSite({ drafts: { generate } })
    expect((await site.request('POST', '/forms/draft', { description: 'x' })).status).toBe(403)
    expect((await site.request('POST', '/forms/draft', { description: 'x' }, { as: site.tokens.customer })).status).toBe(403)
    expect((await site.request('POST', '/forms/draft', undefined, { as: site.tokens.editor, raw: '{"description":"x"}', headers: { 'content-type': 'text/plain' } })).status).toBe(400)
    for (const description of ['', '   ', 5, 'x'.repeat(10_001)]) expect((await site.request('POST', '/forms/draft', { description }, { as: site.tokens.editor })).status).toBe(400)
    expect(generate).not.toHaveBeenCalled()
    for (let n = 0; n < 20; n++) expect((await site.request('POST', '/forms/draft', { description: 'x' }, { as: site.tokens.editor })).status).toBe(200)
    expect((await site.request('POST', '/forms/draft', { description: 'x' }, { as: site.tokens.editor })).body.error).toBe('tooMany')
    expect(generate).toHaveBeenCalledTimes(20)
  })

  it('isn’t there without a model, and keeps what went wrong for the log', async () => {
    const without = await createSite()
    expect((await without.request('POST', '/forms/draft', { description: 'x' }, { as: without.tokens.editor })).status).toBe(404)
    const site = await createSite({ drafts: { generate: () => { throw new Error('key sk-secret is wrong') } } })
    const { status, body } = await site.request('POST', '/forms/draft', { description: 'x' }, { as: site.tokens.editor })
    expect([status, body]).toEqual([502, { ok: false, error: 'failed' }])
  })
})
