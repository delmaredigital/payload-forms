// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder, type BuilderProps, type SaveResult } from '../../src/builder/Builder.js'
import * as ops from '../../src/builder/ops.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { defaultQuestionTypes as types, validateDefinition, type FollowUp, type FormDefinition, type Question } from '../../src/core/index.js'
import { NEEDS_COPY } from '../../src/core/places.js'

/* Choices that come from a collection of the site, in the builder. */

const typed: Question = { id: 'course', type: 'radio', label: 'Course', settings: { choices: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }] } }
const sourced: Question = { ...typed, settings: { choicesFrom: 'courses' } }
const note = (value?: string): Question => ({ id: 'note', type: 'shortText', label: 'Note', ...(value && { showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'is', value }] } }) })
const form = (...questions: Question[]): FormDefinition => ({ pages: [{ id: 'p', questions }] })
const offer = { courses: { choices: [{ id: '1-x', label: 'Pottery' }, { id: '2-x', label: 'Cooking' }] }, trips: { choices: [] }, broken: { problem: 'The choices couldn’t be looked up. Ask your developer to look at the log.' } }

let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function open(definition: FormDefinition, props: Partial<BuilderProps> = {}) {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const loadChoices = vi.fn(async () => offer)
  const { container } = render(<Builder initial={{ title: 'Sign-up', definition, acceptingResponses: true, closesAt: null, template: false }} published={false} changed save={save} publish={save} sources={[{ name: 'courses', label: 'Courses' }, { name: 'trips', label: 'Trips' }, { name: 'broken', label: 'Broken' }]} loadChoices={loadChoices} canRestrict {...props} />)
  const saved = (check: (form: FormDefinition) => void) => waitFor(() => check(save.mock.lastCall![0].definition), { timeout: 3000 })
  return { saved, save, container, loadChoices }
}
const from = () => screen.getByRole('combobox', { name: 'Choices come from' })
const settings = () => within(screen.getByRole('complementary', { name: 'Settings' }))

describe('choices from a collection', () => {
  it('can be chosen for a question, and show what visitors get, without storing it', async () => {
    const { saved, container } = open(form(typed, note()))
    await user.selectOptions(from(), 'Courses')
    expect(await settings().findByText('Pottery')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a choice' })).toBeNull()
    // Also in the form itself.
    expect(within(screen.getByRole('main')).getByText('Cooking')).toBeTruthy()
    // How full a course is would tell everyone about the answer.
    expect(screen.queryByRole('checkbox', { name: 'Only some people may see the answer' })).toBeNull()
    await saved((form) => {
      expect(form.pages[0]!.questions[0]!.settings).toEqual({ choicesFrom: 'courses' })
      expect(validateDefinition(form)).toEqual([])
    })
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
    await user.selectOptions(from(), 'A list you type here')
    await saved((form) => expect((form.pages[0]!.questions[0]!.settings!.choices as object[])).toHaveLength(2))
  })

  it('say so when nothing is on offer, or when they can’t be looked up', async () => {
    open(form(sourced))
    await user.selectOptions(from(), 'Trips')
    expect(await settings().findByText('No choices are available right now.')).toBeTruthy()
    await user.selectOptions(from(), 'Broken')
    expect(await settings().findByText(offer.broken.problem)).toBeTruthy()
    // Not the same as nothing.
    expect(screen.queryByText(/^There is nothing to choose/)).toBeNull()
    cleanup()
    open(form(sourced), { loadChoices: async () => undefined })
    expect(await settings().findByText('The choices couldn’t be looked up. Try again later.')).toBeTruthy()
  })

  it.each([['is gone from the site', async () => ({ trips: { choices: [] } })], ['can’t be asked', async () => { throw new Error('offline') }]])('never load forever when the collection %s', async (_, loadChoices) => {
    open(form(sourced), { loadChoices: loadChoices as never })
    await waitFor(() => expect(settings().queryByText('Loading…')).toBeNull())
    expect(settings().getByText(/^(This site no longer offers|The choices couldn’t)/)).toBeTruthy()
    // The test says why it can't show the question.
    await user.click(screen.getByRole('button', { name: 'Test' }))
    expect(within(screen.getByRole('main')).getByText(/^(This site no longer offers|The choices couldn’t)/)).toBeTruthy()
  })

  it('are in the design too', async () => {
    open(form(sourced))
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Design' }))
    expect(within(screen.getByRole('main')).getByText('Pottery')).toBeTruthy()
  })

  it('only offer comparing once there is something to compare with', async () => {
    const { save } = open(form({ ...sourced, settings: { choicesFrom: 'trips' } }, note()))
    await settings().findByText('No choices are available right now.')
    await user.click(screen.getByRole('button', { name: 'Edit “Note”' }))
    await user.click(screen.getByRole('button', { name: 'Only when…' }))
    expect([...screen.getByRole<HTMLSelectElement>('combobox', { name: 'Condition' }).options].map(({ value }) => value)).toEqual(['answered', 'notAnswered'])
    await user.selectOptions(screen.getByRole('combobox', { name: 'Condition' }), 'is not answered')
    await waitFor(() => expect(save.mock.lastCall![0].definition.pages[0]!.questions[1]!.showWhen!.conditions).toEqual([{ question: 'course', operator: 'notAnswered' }]), { timeout: 3000 })
  })

  it('have emails that compared the old choices set again, and one undo brings all of it back', async () => {
    const followUps: FollowUp[] = [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hello', when: { match: 'all', conditions: [{ question: 'course', operator: 'is', value: '1-x' }] } }]
    const { save } = open(form(sourced, note('1-x')), { initial: { title: 'Sign-up', definition: form(sourced, note('1-x')), acceptingResponses: true, closesAt: null, template: false, followUps } })
    await settings().findByText('Pottery')
    await user.selectOptions(from(), 'Trips')
    expect(screen.getByText('What happens after someone sends the form depends on this question. Check it under Settings.')).toBeTruthy()
    // Still there, but not without its condition: then everyone would get it.
    await waitFor(() => expect((save.mock.lastCall![0].followUps![0] as any).when.conditions).toEqual([{ question: 'course', operator: 'is' }]), { timeout: 3000 })
    save.mockClear()
    await user.click(screen.getByRole('button', { name: 'Publish' }))
    expect(await screen.findByRole('list', { name: 'Fix these before publishing' })).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => { const draft = save.mock.lastCall![0]; expect(draft.followUps).toEqual(followUps); expect(draft.definition).toEqual(form(sourced, note('1-x'))) }, { timeout: 3000 })
  })

  it('count with their price in the collection, which isn’t stored with the form', async () => {
    const total: Question = { id: 'total', type: 'calculation', label: 'Total', settings: { currency: 'EUR', parts: [{ question: 'course' }] } }
    const { save } = open(form(sourced, total), { loadChoices: async () => ({ courses: { choices: [{ id: '1-x', label: 'Pottery', price: 20 }, { id: '2-x', label: 'Cooking' }] } }) })
    await settings().findByText('Pottery')
    expect(settings().queryByText('Cooking')).toBeNull()
    expect(settings().getByText('No usable price, so visitors can’t choose it here: Cooking')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Edit “Total”' }))
    expect(settings().getByText('Each choice counts with its price in the collection.')).toBeTruthy()
    expect(settings().getByText('No usable price, so visitors can’t choose it here: Cooking')).toBeTruthy()
    await user.click(settings().getByRole('checkbox', { name: 'Half the width' }))
    await waitFor(() => expect(save.mock.lastCall![0].definition.pages[0]!.questions[1]).toEqual({ ...total, width: 'half' }), { timeout: 3000 })
    await user.click(screen.getByRole('button', { name: 'Test' }))
    await user.click(await screen.findByRole('radio', { name: 'Pottery' }))
    expect(within(screen.getByRole('main')).getByText('€20.00')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Cooking' })).toBeNull()
  })

  it('make an email ask for its condition again when the kind of question changes', async () => {
    const followUps: FollowUp[] = [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hello', when: { match: 'all', conditions: [{ question: 'course', operator: 'is', value: '1-x' }] } }]
    const { save } = open(form(sourced), { initial: { title: 'Sign-up', definition: form(sourced), acceptingResponses: true, closesAt: null, template: false, followUps } })
    await settings().findByText('Pottery')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind of question' }), 'Several choices')
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const condition = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Condition' })
    expect(condition().selectedOptions[0]!.textContent).toBe('Choose a condition')
    expect(screen.queryByRole('combobox', { name: 'Choice' })).toBeNull()
    await user.selectOptions(condition(), 'includes')
    await waitFor(() => expect((save.mock.lastCall![0].followUps![0] as any).when.conditions).toEqual([{ question: 'course', operator: 'includes', value: '1-x' }]), { timeout: 3000 })
  })

  it('are tested only with what is on offer at that moment', async () => {
    const answers: ((found: typeof offer | undefined) => void)[] = []
    open(form(sourced), { loadChoices: () => new Promise((done) => { answers.push(done) }) })
    answers[0]!(offer)
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Test' }))
    expect(screen.queryByRole('radio', { name: 'Pottery' })).toBeNull()
    answers[1]!({ ...offer, courses: { choices: [{ id: '3-x', label: 'Dancing' }] } } as never)
    expect(await screen.findByRole('radio', { name: 'Dancing' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    expect(screen.queryByRole('radio', { name: 'Dancing' })).toBeNull()
    answers[2]!(undefined)
    expect(await screen.findByText('The choices couldn’t be looked up. Try again later.')).toBeTruthy()
    // Nothing can be tried without them.
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Build' }))
    expect(within(screen.getByRole('main')).queryByText('…')).toBeNull()
  })

  it('aren’t mentioned on a site without collections', () => {
    open(form(typed), { sources: undefined })
    expect(screen.queryByRole('combobox', { name: 'Choices come from' })).toBeNull()
  })

  it('can be used in rules, also after one is gone', async () => {
    const { saved } = open(form(sourced, note()))
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Edit “Note”' }))
    await user.click(screen.getByRole('button', { name: 'Only when…' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Choice' }), 'Cooking')
    expect(screen.getByText('This question shows when “Course” is “Cooking”.')).toBeTruthy()
    await saved((form) => { expect(form.pages[0]!.questions[1]!.showWhen!.conditions).toEqual([{ question: 'course', operator: 'is', value: '2-x' }]); expect(JSON.stringify(form)).not.toContain('Cooking') })
    cleanup()
    open(form(sourced, note('9-x')))
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Edit “Note”' }))
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Choice' }).selectedOptions[0]!.textContent).toBe('No longer offered')
    expect(screen.getByText('This question shows when “Course” is “something no longer offered”.')).toBeTruthy()
  })

  it('can have a waiting list, and are looked up again for each test', async () => {
    const { saved, loadChoices } = open(form(sourced))
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await user.click(screen.getByRole('checkbox', { name: 'Offer a waiting list' }))
    await saved((form) => expect(form.places).toEqual({ waitingList: true }))
    const before = loadChoices.mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Test' }))
    expect(loadChoices.mock.calls.length).toBe(before + 1)
    expect(await screen.findByRole('radio', { name: 'Pottery' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    expect(loadChoices.mock.calls.length).toBe(before + 2)
  })

  it('offers to duplicate a form that can’t change to them anymore', async () => {
    const onDuplicate = vi.fn()
    open(form(sourced), { publish: async () => ({ ok: false, message: NEEDS_COPY.taken }), onDuplicate })
    await settings().findByText('Pottery')
    await user.click(screen.getByRole('button', { name: 'Publish' }))
    await user.click(await screen.findByRole('button', { name: 'Duplicate this form' }))
    expect(onDuplicate).toHaveBeenCalled()
  })
})

describe('changing where choices come from', () => {
  it('takes out rules about the choices from before, and keeps the others', () => {
    const answered: Question = { id: 'other', type: 'shortText', label: 'Other', showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'answered' }] } }
    const next = ops.setSource(form(typed, note('a'), answered), 'course', 'courses', [], types)
    expect(next.pages[0]!.questions.map(({ showWhen }) => showWhen?.conditions.length)).toEqual([undefined, undefined, 1])
    const other = ops.setSource(form(sourced, note('1-x')), 'course', 'trips', [], types)
    expect(other.pages[0]!.questions[1]!.showWhen).toBeUndefined()
  })
  it('never leaves a price without its amounts unnoticed', () => {
    const total: Question = { id: 'total', type: 'calculation', label: 'Total', settings: { start: 5, parts: [{ question: 'course', values: { a: 20 } }] } }
    expect(validateDefinition(form(typed, total))).toEqual([])
    const switched = ops.setSource(form(typed, total), 'course', 'courses', [], types)
    // Their prices are in the collection now, and none of the old ones is left.
    expect(ops.findQuestion(switched, 'total')!.question.settings).toEqual({ start: 5, parts: [{ question: 'course' }] })
    expect(validateDefinition(switched)).toEqual([])
    // As a list again, someone has to say what each one costs.
    expect(validateDefinition(ops.setSource(switched, 'course', undefined, ['x', 'y'], types)).map(({ message }) => message)).toEqual(['The calculation has no value for any of the choices of a question.'])
  })
  it.each([typed, sourced])('takes comparisons with choices out when the question has none anymore', (question) => {
    const id = question === typed ? 'a' : '1-x'
    const next = ops.changeType(form(question, note(id)), 'course', 'shortText', types, [])
    expect(next.pages[0]!.questions[1]!.showWhen).toBeUndefined()
  })
  it('stays when the question becomes another kind, and goes when it has no choices', () => {
    expect(ops.findQuestion(ops.changeType(form(sourced), 'course', 'checkboxes', types, ['x', 'y']), 'course')!.question.settings).toEqual({ choicesFrom: 'courses' })
    expect(ops.findQuestion(ops.changeType(form(sourced), 'course', 'shortText', types, ['x', 'y']), 'course')!.question.settings).toBeUndefined()
    // A rule about several of them stays when the kind changes.
    const many = form({ ...sourced, type: 'radio' }, { ...note(), showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'isAnyOf', value: ['1-x', '9-x'] }] } })
    expect(ops.changeType(many, 'course', 'dropdown', types, []).pages[0]!.questions[1]!.showWhen!.conditions[0]!.value).toEqual(['1-x', '9-x'])
  })
})
