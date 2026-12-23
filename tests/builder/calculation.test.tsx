// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Builder, type SaveResult } from '../../src/builder/Builder.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { validateDefinition, type FormDefinition } from '../../src/core/index.js'
import { PayloadForm, type SendBody, type SendResult } from '../../src/react/index.js'

const definition: FormDefinition = { pages: [{ id: 'p1', questions: [
  { id: 'course', type: 'radio', label: 'Course', settings: { choices: [{ id: 'bread', label: 'Bread' }, { id: 'cake', label: 'Cake' }] } },
  { id: 'people', type: 'number', label: 'People' },
] }] }
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); sessionStorage.clear(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const button = (name: string) => screen.getByRole('button', { name })
const violations = async (container: Element) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)

it('builds a price', async () => {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const { container } = render(<Builder initial={{ title: 'Course', definition, acceptingResponses: true, closesAt: null, template: false }} published={false} changed save={save} publish={save} />)
  await user.click(button('Edit “People”'))
  await user.click(button('Add a question after this one'))
  await user.click(button('Calculation'))
  expect(screen.queryByRole('checkbox', { name: 'Visitors must answer this' })).toBeNull()
  await user.click(button('Choose what to add up'))
  await user.type(screen.getByRole('spinbutton', { name: 'Bread' }), '45')
  await user.type(screen.getByRole('spinbutton', { name: 'Cake' }), '60.5')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Multiply by' }), 'People')
  await user.type(screen.getByRole('spinbutton', { name: 'Start with' }), '5')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Shown as' }), 'USD')
  await waitFor(() => {
    const form = save.mock.lastCall![0].definition
    expect(form.pages[0]!.questions[2]).toMatchObject({ type: 'calculation', label: 'Total', settings: { start: 5, currency: 'USD', parts: [{ question: 'course', values: { bread: 45, cake: 60.5 }, times: 'people' }] } })
    expect(validateDefinition(form)).toEqual([])
  }, { timeout: 3000 })
  // What a visitor sees before answering.
  expect(within(screen.getByRole('main')).getByText('$5.00')).toBeTruthy()
  expect(await violations(container)).toEqual([])
  await user.click(button('Remove Course'))
  await waitFor(() => expect((save.mock.lastCall![0].definition.pages[0]!.questions[2]!.settings as any).parts).toEqual([]), { timeout: 3000 })
  await user.click(button('Edit “Course”'))
  expect(screen.queryByText(/This answer is used by/)).toBeNull()
})

it('shows visitors the total as they go, and leaves it to the server', async () => {
  const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
  const onSent = vi.fn()
  const form: FormDefinition = { pages: [{ id: 'p', questions: [...definition.pages[0]!.questions, { id: 'total', type: 'calculation', label: 'Total', help: 'You pay on the day.', settings: { currency: 'USD', parts: [{ question: 'course', values: { bread: 45 }, times: 'people' }] } }] }] }
  const { container } = render(<PayloadForm form={{ id: 1, version: 1, definition: form }} send={send} onSent={onSent} locale="en-US" />)
  const total = screen.getByRole('status', { name: 'Total' })
  expect(total.textContent).toBe('$0.00')
  await user.click(screen.getByRole('radio', { name: 'Bread' }))
  expect(total.textContent).toBe('$45.00')
  await user.type(screen.getByRole('textbox', { name: 'People' }), '2')
  expect(total.textContent).toBe('$90.00')
  expect(await violations(container)).toEqual([])
  await user.click(button('Send'))
  await waitFor(() => expect(onSent).toHaveBeenCalledWith({ course: 'bread', people: 2, total: 90 }, {}))
  expect(send.mock.lastCall![0].answers.total).toBeUndefined()
})
