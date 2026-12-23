import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { checkExtensions, checkStages, defaultQuestionTypes, validateDefinition, validateFollowUps, type FormDefinition } from '../../src/core/index.js'
import { createT } from '../../src/builder/translate.js'
import { de } from '../../src/builder/languages/de.js'
import { es } from '../../src/builder/languages/es.js'
import { fr } from '../../src/builder/languages/fr.js'

const german = createT('de', [], de)
const responses = { one: '{count} response', other: '{count} responses' }

describe('a text', () => {
  it('is found for a language of one country too', () => {
    expect(['de-AT', 'de_AT', 'DE'].map((language) => createT(language, [{ de: { Yes: 'Ja' } }])('Yes'))).toEqual(['Ja', 'Ja', 'Ja'])
  })
  it('is its own translation in English, and where nobody translated it', () => {
    expect(createT()('Remove {name}', { name: 'Age' })).toBe('Remove Age')
    expect(german('Nobody translated {name}.', { name: 'this' })).toBe('Nobody translated this.')
  })
  it('takes the form a number needs, by the rules of the language that is shown', () => {
    expect([0, 1, 2].map((count) => createT()(responses, { count }))).toEqual(['0 responses', '1 response', '2 responses'])
    expect([0, 1, 2].map((count) => german(responses, { count }))).toEqual(['0 Einsendungen', '1 Einsendung', '2 Einsendungen'])
    // French counts nothing like one.
    expect([0, 1, 2].map((count) => createT('fr', [], fr)(responses, { count }))).toEqual(['0 envoi', '1 envoi', '2 envois'])
    // Polish has more forms than English.
    const polish = createT('pl', [{ pl: { '{count} responses': { one: '{count} odpowiedź', few: '{count} odpowiedzi', many: '{count} odpowiedzi…', other: '{count} odpowiedzi' } } }])
    expect([1, 2, 5].map((count) => polish(responses, { count }))).toEqual(['1 odpowiedź', '2 odpowiedzi', '5 odpowiedzi…'])
    // Without a translation, English rules go with the English text.
    expect(createT('fr')(responses, { count: 0 })).toBe('0 responses')
  })
  it('never fills in what is part of a value', () => {
    expect(german('Remove {name}', { name: '{name} $& {count}' })).toBe('{name} $& {count} entfernen')
  })
  it('writes numbers as the language does', () => {
    expect(german(responses, { count: 12345 })).toBe('12.345 Einsendungen')
  })
  it('keeps one sentence around elements', () => {
    const { props } = german.rich('{part} of {total} · {percent}', { part: 'X', total: 1234, percent: '5 %' }) as ReactElement<{ children: ReactNode }>
    expect((props.children as ReactNode[]).join('')).toBe('X von 1.234 · 5 %')
    expect(isValidElement(german.rich('Yes', {}))).toBe(true)
  })
  it('can be changed by a site and by an extension, the closest one first', () => {
    const site = createT('de', [{ de: { Publish: 'Freigeben', Seats: 'Sitze' } }], de)
    expect([site('Publish'), site('Delete'), site('Seats')]).toEqual(['Freigeben', 'Löschen', 'Sitze'])
    const own = site.with({ de: { Seats: 'Sitzplätze', 'Row {row} is full.': 'Reihe {row} ist belegt.' } })
    expect([own('Publish'), own('Seats'), own.message('Row 7 is full.')]).toEqual(['Freigeben', 'Sitzplätze', 'Reihe 7 ist belegt.'])
    expect(site('Seats')).toBe('Sitze')
  })
  it('of a language covers its regions, and one the browser doesn’t know shows English', () => {
    expect(createT('de-AT', [{ de: { Seats: 'Sitze' } }])('Seats')).toBe('Sitze')
    expect(createT('zhTw').locale).toBe('zh-TW')
    expect(createT('not a language').locale).toBeUndefined()
    expect(createT('not a language')(responses, { count: 2 })).toBe('2 responses')
  })
})

describe('a finished English message', () => {
  it('keeps the words of whoever made the form', () => {
    expect(german.message('Follow-up 2: “Name is empty.” needs another kind of question.')).toBe('Folgeaktion 2: „Name is empty.“ braucht eine andere Art von Frage.')
    expect(german.message('Another question uses the name “The label” in links too.')).toBe('Eine andere Frage verwendet in Links ebenfalls den Namen „The label“.')
  })
  it('can be several in a row, all or none', () => {
    expect(german.message('The label is empty. Choose a picture. And 1200 more.')).toBe('Die Frage darf nicht leer sein. Wählen Sie ein Bild. Und 1.200 weitere.')
    expect(german.message('The label is empty. Seats are odd.')).toBe('The label is empty. Seats are odd.')
    expect(german.message('Follow-up 1: write a subject. Follow-up 2: write a message.')).toBe('Folgeaktion 1: Schreiben Sie einen Betreff. Folgeaktion 2: Schreiben Sie eine Nachricht.')
  })
  it('stays as it is when it isn’t ours', () => {
    for (const text of ['', 'Boom', 'Follow-up 1: boom', 'connect ECONNREFUSED 127.0.0.1:9', 'Titel: Dieses Feld ist erforderlich.', 'New', 'boom is empty.']) expect(german.message(text)).toBe(text)
  })
})

/** Forms with everything wrong that can be wrong, so that each message is one the core really sends. */
const messages = (() => {
  const all = new Set<string>()
  const long = 'x'.repeat(20_000)
  const form = (rest: object, question: object = {}) => ({ pages: [{ id: 'p', questions: [{ id: 'a', type: 'shortText', label: 'A' }, { id: 'n', type: 'number', label: 'N', settings: { integer: true, min: 1 } }, { id: 'c', type: 'radio', label: 'C', settings: { choices: [{ id: 'x', label: 'X' }] } }, { id: 'q', type: 'shortText', label: 'Q', ...question }] }], ...rest })
  const check = (definition: unknown) => { for (const { message } of validateDefinition(definition)) all.add(message) }
  const settings = (type: string, ...many: object[]) => many.forEach((one) => check(form({}, { type, settings: one })))
  for (const definition of [undefined, {}, { pages: [] }, { pages: [1] }, { pages: [{ id: 'p', questions: [] }] }, { pages: [{ id: 'p', questions: [1] }] }, { pages: [{ id: 'p', questions: [{ id: 'h', type: 'statement', label: 'H' }] }] }, { pages: [{ id: '', questions: [{ id: '!', type: 'shortText', label: 'A' }] }] }, { pages: Array.from({ length: 200 }, (_, index) => ({ id: `p${index}`, questions: Array.from({ length: 20 }, (_, at) => ({ id: `q${index}x${at}`, type: 'shortText', label: 'A' })) })) }]) check(definition)
  for (const bad of ['', 5, long, '\u0000']) {
    check(form({ submitLabel: bad, welcome: { title: bad, message: bad, button: bad }, confirmation: { title: bad, message: bad, button: bad }, places: { max: 5, waiting: { title: bad, message: bad } } }, { label: bad, help: bad }))
    check({ pages: [{ id: 'p', title: bad, description: bad, questions: [{ id: 'a', type: 'shortText', label: 'A' }] }] })
    const image = { url: '/a.png', alt: bad }
    check(form({ design: { logo: image }, welcome: { image } }))
    settings('radio', { choices: [{ id: 'x', label: bad }] })
    settings('rating', { lowLabel: bad, highLabel: bad })
    settings('calculation', { parts: [{ question: 'n' }], unit: bad })
    for (const followUp of [{ id: 'f', type: 'email', to: { addresses: ['a@example.com'] }, subject: bad, message: bad }]) for (const { message } of validateFollowUps([followUp], form({}) as FormDefinition)) all.add(message)
  }
  for (const rest of [{ versions: 1 }, { odd: 1 }, { welcome: 1, confirmation: 1 }, { confirmation: { url: 'javascript:x' } }, { welcome: { layout: 'odd', shade: 99, image: {} } }, { design: 1 }, { design: { odd: 1, background: 'red', text: 'red', accent: 'red', display: 'x', headingFont: '!', corners: 'x', logo: { url: '/a', odd: 1 } } }, { design: { logo: { url: '/a', focusX: 200 } } }, { design: { logo: { url: '/a', media: {} } } },
    { places: 1 }, { places: {} }, { places: { max: 0, waitingList: 1, showLeft: 1, waiting: 1, odd: 1 } }, { places: { max: 5, countBy: 'gone' } }]) check(form(rest))
  for (const question of [{ id: 'a' }, { id: 'answers' }, { id: '__proto__' }, { required: 1, restricted: 1, hidden: 1, width: 'x', extensions: 1 }, { extensions: { people: long } }, { link: '1' }, { link: 'x', hidden: true, required: true }, { hidden: true }, { type: 'odd' }, { type: 'seats/row' }, { type: 'statement', link: 'x' }, { settings: 1 }, { settings: { odd: 1 } }, { type: 'calculation', required: true, settings: { parts: [{ question: 'n' }] } }, { type: 'radio', restricted: true, settings: { choices: [{ id: 'x', label: 'X', places: { max: 3 } }] } },
    ...[{}, { match: 'all', conditions: [{}] }, { match: 'all', conditions: [{ question: 'gone', operator: 'is', value: 'x' }] }, { match: 'all', conditions: [{ question: 'c', operator: 'is', value: 'odd' }] }, { match: 'all', conditions: Array.from({ length: 500 }, () => ({ question: 'a', operator: 'answered' })) }].map((showWhen) => ({ showWhen }))]) check(form({}, question))
  check({ ...form({ places: { max: 5, countBy: 'r' } }), pages: [{ id: 'p', questions: [{ id: 'r', type: 'number', label: 'R', restricted: true, settings: { integer: true, min: 1 } }] }] })
  check({ ...form({ places: { max: 5, countBy: 'r' } }), pages: [{ id: 'p', questions: [{ id: 'r', type: 'number', label: 'R' }] }] })
  check({ pages: [{ id: 'p', questions: [{ id: 'a', type: 'shortText', label: 'A', link: 'x' }, { id: 'b', type: 'shortText', label: 'B', link: 'X' }] }] })
  settings('shortText', { minLength: 5, maxLength: 2 }, { minLength: -1, maxLength: 'x' })
  settings('number', { min: 5, max: 1 }, { min: 'x', max: 'x', integer: 1 })
  settings('date', { min: 'x', max: 'x' }, { min: '2026-02-02', max: '2026-01-01' })
  settings('rating', { max: 99 })
  settings('checkboxes', { choices: [{ id: 'x', label: 'X' }], min: 3 }, { choices: [{ id: 'x', label: 'X' }], min: -1, max: -1 })
  settings('radio', {}, { choices: [{ label: 'X' }] }, { choices: [{ id: 'x', label: 'X' }, { id: 'x', label: 'Y' }] }, { choices: [{ id: 'x', label: 'X', odd: 1 }] }, { choices: [{ id: 'x', label: 'X', places: { max: 0 } }] }, { choices: Array.from({ length: 2000 }, (_, index) => ({ id: `x${index}`, label: 'X' })) })
  settings('image', {}, { image: {} })
  settings('video', {}, { url: 'https://example.com' })
  settings('file', { kinds: ['x'], maxFiles: 0 })
  settings('calculation', {}, { parts: 1 }, { parts: [1] }, { parts: [{ question: 'n', odd: 1 }] }, { parts: [{ question: 'n', each: 'x' }] }, { parts: [{ question: 'n', times: 1 }] }, { parts: [{ question: 'n', values: 1 }] }, { parts: Array.from({ length: 500 }, () => ({ question: 'n' })) }, { parts: [{ question: 'n' }], start: 'x', decimals: 9, currency: 'x' },
    { parts: [{ question: 'gone' }] }, { parts: [{ question: 'a' }] }, { parts: [{ question: 'c', values: { gone: 1 } }] })
  check({ pages: [{ id: 'p', questions: [{ id: 'r', type: 'number', label: 'R', restricted: true }, { id: 's', type: 'calculation', label: 'S', settings: { parts: [{ question: 'r' }] } }] }] })

  const actions = [{ name: 'crm', label: 'Send to the CRM', inputs: [{ name: 'to', label: 'Is “it” empty?', required: true, accepts: ['email'] }] }] as never
  const good = form({}) as FormDefinition
  const email = { id: 'f', type: 'email', to: { addresses: ['a@example.com'] }, subject: 'S', message: 'M' }
  const action = { id: 'f', type: 'action', action: 'crm' }
  for (const followUps of [1, Array.from({ length: 21 }, () => email), [1], [{ ...email, for: 'x' }], [{ ...email, to: { question: 'a' } }], [{ ...email, to: { addresses: [] } }], [{ ...email, to: { addresses: Array(21).fill('a@example.com') } }], [{ ...email, to: { addresses: ['x y'] } }], [{ ...email, replyTo: 'a' }], [{ ...email, message: '{{gone}}' }], [{ ...action, action: 'gone' }], [action], [{ ...action, inputs: { to: 'gone' } }], [{ ...action, inputs: { to: 'a' } }], [{ ...action, inputs: { to: 'n' } }], [{ id: 'f', type: 'x' }], [{ ...email, when: {} }]]) for (const { message } of validateFollowUps(followUps, good, defaultQuestionTypes, actions)) all.add(message)
  for (const { message } of validateFollowUps([{ ...email, replyTo: 'm' }], { pages: [{ id: 'p', questions: [{ id: 'm', type: 'email', label: 'M', restricted: true }] }] })) all.add(message)
  for (const stages of [1, Array.from({ length: 21 }, () => 1), [{ id: 'a', name: '' }], [{ id: 'a', name: long }], [{}]]) all.add(checkStages(stages)!)
  for (const { message } of checkExtensions([{ name: 'seats', check: () => { throw new Error('boom') } }], {}, good, defaultQuestionTypes)) all.add(message)
  return [...all]
})()
/** Only from code that writes wrong settings, never from the builder. */
const forDevelopers = /must be [a-z]+ or [a-z]+( or [a-z]+)?\.$/

it('finds many different messages in the core', () => expect(messages.length).toBeGreaterThan(100))
it.each([['de', de], ['es', es], ['fr', fr]])('says all that the core can find wrong in %s', (language, dictionary) => {
  const t = createT(language, [], dictionary)
  expect(messages.filter((message) => !forDevelopers.test(message) && t.message(message) === message)).toEqual([])
  // None of our English is left inside.
  expect(messages.map(t.message).filter((message) => !forDevelopers.test(message) && /\b(the|must|is|has|choose|write|question type)\b/i.test(message.replace(/[„«“][^“»”]*[“»”]/g, '').replace(/ min\b/, '')))).toEqual([])
})
