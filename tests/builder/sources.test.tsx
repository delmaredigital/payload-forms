// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder, type BuilderProps, type SaveResult } from '../../src/builder/Builder.js'
import * as ops from '../../src/builder/ops.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { defaultQuestionTypes as types, validateDefinition, type FormDefinition, type Question } from '../../src/core/index.js'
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
    expect(await settings().findByText('Nothing. Visitors see that there is nothing to choose right now.')).toBeTruthy()
    await user.selectOptions(from(), 'Broken')
    expect(await settings().findByText(offer.broken.problem)).toBeTruthy()
    // Not the same as nothing.
    expect(screen.queryByText(/^There is nothing to choose/)).toBeNull()
    cleanup()
    open(form(sourced), { loadChoices: async () => undefined })
    expect(await settings().findByText('The choices couldn’t be looked up. Try again later.')).toBeTruthy()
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
  it('stays when the question becomes another kind, and goes when it has no choices', () => {
    expect(ops.findQuestion(ops.changeType(form(sourced), 'course', 'checkboxes', types, ['x', 'y']), 'course')!.question.settings).toEqual({ choicesFrom: 'courses' })
    expect(ops.findQuestion(ops.changeType(form(sourced), 'course', 'shortText', types, ['x', 'y']), 'course')!.question.settings).toBeUndefined()
    // A rule about several of them stays when the kind changes.
    const many = form({ ...sourced, type: 'radio' }, { ...note(), showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'isAnyOf', value: ['1-x', '9-x'] }] } })
    expect(ops.changeType(many, 'course', 'dropdown', types, []).pages[0]!.questions[1]!.showWhen!.conditions[0]!.value).toEqual(['1-x', '9-x'])
  })
})
