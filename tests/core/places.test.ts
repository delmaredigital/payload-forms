import { describe, expect, it } from 'vitest'
import { countPlaces, defaultQuestionTypes, FORM_POOL, placeLimits, placesFor, placesLeft, tooFullFor, validateDefinition, type FormDefinition } from '../../src/core/index.js'

const course = (places?: FormDefinition['places'], seats: Record<string, unknown> = { max: 2 }): FormDefinition => ({
  ...(places && { places }),
  pages: [{ id: 'p', questions: [
    { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 1, integer: true } },
    { id: 'day', type: 'radio', label: 'Day', settings: { choices: [{ id: 'mon', label: 'Monday', places: seats }, { id: 'tue', label: 'Tuesday' }] } },
    { id: 'extras', type: 'checkboxes', label: 'Extras', settings: { choices: [{ id: 'lunch', label: 'Lunch', places: { max: 3 } }, { id: 'tour', label: 'Tour', places: { max: 1 } }] } },
  ] }],
})
const messages = (form: FormDefinition) => validateDefinition(form).map(({ message }) => message)

describe('places', () => {
  it('knows what can be full', () => {
    expect([...placeLimits(course({ max: 10 }))]).toEqual([[FORM_POOL, 10], ['day:mon', 2], ['extras:lunch', 3], ['extras:tour', 1]])
    expect([...placeLimits(course())].map(([pool]) => pool)).toEqual(['day:mon', 'extras:lunch', 'extras:tour'])
  })

  it('counts what a response takes', () => {
    const form = course({ max: 10, countBy: 'people' })
    expect(placesFor(form, { people: 3, day: 'mon', extras: ['lunch', 'tour'] }, defaultQuestionTypes)).toEqual({ amount: 3, picks: ['day:mon', 'extras:lunch', 'extras:tour'] })
    // A choice without a limit takes nothing, and whoever wasn't asked comes alone.
    expect(placesFor(form, { day: 'tue' }, defaultQuestionTypes)).toEqual({ amount: 1, picks: ['day:tue'] })
    expect(placesFor(course({ max: 10 }), { people: 3 }, defaultQuestionTypes).amount).toBe(1)
  })

  it('gives all places or none', () => {
    const limits = placeLimits(course({ max: 4 }))
    const left = placesLeft(limits, countPlaces([{ amount: 2, picks: ['extras:lunch'] }]))
    expect([...left]).toEqual([[FORM_POOL, 2], ['day:mon', 2], ['extras:lunch', 1], ['extras:tour', 1]])
    expect(tooFullFor({ amount: 2, picks: ['day:mon'] }, left)).toEqual([])
    expect(tooFullFor({ amount: 2, picks: ['day:mon', 'extras:lunch'] }, left)).toEqual(['extras:lunch'])
    expect(tooFullFor({ amount: 3, picks: [] }, left)).toEqual([FORM_POOL])
  })

  it('is full, not below zero, once the limit is lowered', () => {
    expect(placesLeft(new Map([[FORM_POOL, 2]]), countPlaces([{ amount: 5, picks: [] }])).get(FORM_POOL)).toBe(0)
  })

  it('checks the settings before publishing', () => {
    expect(messages(course())).toEqual([])
    expect(messages(course({ max: 10, countBy: 'people', waitingList: true, showLeft: true }))).toEqual([])
    expect(messages(course({ max: 0 }))[0]).toContain('whole number from 1')
    expect(messages(course({ max: 1.5 }))[0]).toContain('whole number from 1')
    expect(messages(course({ max: 5, countBy: 'gone' }))[0]).toContain('is gone')
    expect(messages(course({ max: 5, countBy: 'day' }))[0]).toContain('is gone')
    expect(messages(course({ max: 5, waitinglist: true } as never))[0]).toContain('Unknown property')
    for (const seats of [{}, { max: 0 }, { max: '2' }, { max: 2, left: 1 }]) expect(messages(course(undefined, seats))[0], JSON.stringify(seats)).toContain('the places of choice "mon"')
    const loose = course({ max: 5, countBy: 'people' })
    loose.pages[0]!.questions[0]!.settings = { min: 0, integer: true }
    expect(messages(loose)[0]).toContain('whole number of 1 or more')
  })

  it('wants a number somewhere', () => {
    const form = course({ waitingList: true })
    expect(messages(form)).toEqual([])
    form.pages[0]!.questions.splice(1)
    expect(messages(form)).toEqual(['Say how many places there are, for the form or for a choice.'])
  })
})
