// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, expect, it, vi } from 'vitest'
import type { DraftResult } from '../../src/builder/DraftForm.js'
import { TemplatePicker } from '../../src/builder/TemplatePicker.js'
import type { FormDefinition } from '../../src/core/index.js'
import { fontStacks } from '../../src/react/look.js'

afterEach(cleanup)
const definition: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }, { id: 'van', type: 'shortText', label: 'Your van' }] }] }
const button = (name: string) => screen.getByRole('button', { name })

it('shows a draft before it is used, and what to look at', async () => {
  const onPick = vi.fn()
  const draft = vi.fn(async (): Promise<DraftResult> => ({ ok: true, name: 'Cleanup', definition, withoutRule: ['van'] }))
  const { container } = render(<TemplatePicker templates={[]} onPick={onPick} draft={draft} fonts={fontStacks} />)
  expect(button('Write a draft')).toHaveProperty('disabled', true)
  await userEvent.type(screen.getByRole('textbox', { name: 'Describe the form you need' }), 'A cleanup')
  await userEvent.click(button('Write a draft'))
  expect(await screen.findByText('2 questions on 1 page')).toBeTruthy()
  expect(screen.getByText(/Always shown for now.*“Your van”/)).toBeTruthy()
  expect(onPick).not.toHaveBeenCalled()
  expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  await userEvent.click(button('Use this draft'))
  expect(onPick).toHaveBeenCalledWith('Cleanup', definition)
})

it('can be stopped, and says what went wrong', async () => {
  const signals: AbortSignal[] = []
  const draft = vi.fn((_: string, signal: AbortSignal) => { signals.push(signal); return signals.length === 1 ? new Promise<DraftResult>(() => {}) : Promise.resolve<DraftResult>({ ok: false, error: 'noForm' }) })
  render(<TemplatePicker templates={[]} onPick={() => {}} draft={draft} fonts={fontStacks} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Describe the form you need' }), 'Hello')
  await userEvent.click(button('Write a draft'))
  await userEvent.click(button('Cancel'))
  expect(signals[0]!.aborted).toBe(true)
  await userEvent.click(button('Write a draft'))
  expect((await screen.findByRole('alert')).textContent).toMatch(/didn’t turn into a form/)
})

it('isn’t there without a model', () => {
  render(<TemplatePicker templates={[]} onPick={() => {}} fonts={fontStacks} />)
  expect(screen.queryByText('Describe the form you need')).toBeNull()
})
