// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder, type SaveResult } from '../../src/builder/Builder.js'
import * as ops from '../../src/builder/ops.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { defaultQuestionTypes as types, validateDefinition, type FormDefinition } from '../../src/core/index.js'

const definition: FormDefinition = {
  pages: [
    { id: 'p1', questions: [{ id: 'day', type: 'radio', label: 'Day', settings: { choices: [{ id: 'mon', label: 'Monday' }, { id: 'tue', label: 'Tuesday' }] } }] },
    { id: 'p2', questions: [{ id: 'people', type: 'number', label: 'How many are you?', settings: { min: 0, max: 5 } }] },
  ],
}
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const button = (name: string) => screen.getByRole('button', { name })
const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement

function open(more: Partial<Draft> = {}) {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const { container } = render(<Builder initial={{ title: 'Course', definition, acceptingResponses: true, closesAt: null, template: false, ...more }} published={false} changed save={save} publish={save} />)
  const saved = (check: (form: FormDefinition) => void) => waitFor(() => check(save.mock.lastCall![0].definition), { timeout: 3000 })
  return { saved, container }
}

describe('places in the builder', () => {
  it('limits the form and counts everyone someone brings', async () => {
    const { saved, container } = open()
    await user.click(button('Settings'))
    expect(screen.queryByRole('checkbox', { name: 'Offer a waiting list' })).toBeNull()
    await user.type(screen.getByRole('spinbutton', { name: 'How many places there are' }), '12')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Each response takes' }), 'The answer to “How many are you?”')
    await user.click(box('Offer a waiting list'))
    await user.click(box('Show how many places are left'))
    await saved((form) => {
      expect(form.places).toEqual({ max: 12, countBy: 'people', waitingList: true, showLeft: true })
      // So that nobody can take half a place, or none.
      expect(form.pages[1]!.questions[0]!.settings).toEqual({ min: 1, max: 5, integer: true })
      expect(validateDefinition(form)).toEqual([])
    })
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
    await user.clear(screen.getByRole('spinbutton', { name: 'How many places there are' }))
    await saved((form) => expect(form.places).toBeUndefined())
  })

  it('gives single choices places of their own', async () => {
    const { saved } = open()
    await user.click(within(screen.getByRole('navigation', { name: 'Form outline' })).getByText('Day'))
    await user.click(box('Choices can be full'))
    await user.type(screen.getByRole('spinbutton', { name: 'Places for choice 2' }), '8')
    await saved((form) => expect(form.pages[0]!.questions[0]!.settings!.choices).toEqual([{ id: 'mon', label: 'Monday' }, { id: 'tue', label: 'Tuesday', places: { max: 8 } }]))
    await user.click(box('Choices can be full'))
    expect(screen.queryByRole('spinbutton', { name: 'Places for choice 2' })).toBeNull()
    await saved((form) => expect(JSON.stringify(form)).not.toContain('places'))
  })

  it('warns that deleted responses give places back', async () => {
    open({ keepDays: 30, definition: { ...definition, places: { max: 5 } } })
    await user.click(button('Settings'))
    expect(screen.getByText(/gives its place back/)).toBeTruthy()
  })

  it('forgets what no longer means anything', () => {
    const form = ops.setPlaces(definition, { max: 5, countBy: 'people' }, types)
    expect(ops.removeQuestion(form, 'people', types).places).toEqual({ max: 5 })
    expect(ops.removePage(form, 'p2', types).places).toEqual({ max: 5 })
    expect(ops.changeType(form, 'people', 'shortText', types, []).places).toEqual({ max: 5 })
    const choices = [{ id: 'mon', label: 'Monday', places: { max: 2 } }, { id: 'tue', label: 'Tuesday' }]
    const byDay = ops.setPlaces(ops.setChoices(definition, 'day', choices, types), { waitingList: true }, types)
    expect(byDay.places).toEqual({ waitingList: true })
    expect(ops.setChoices(byDay, 'day', choices.slice(1), types)).not.toHaveProperty('places')
    expect(ops.removeQuestion(byDay, 'day', types)).not.toHaveProperty('places')
  })
})
