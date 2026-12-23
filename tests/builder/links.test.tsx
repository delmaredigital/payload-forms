// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Builder, type SaveResult } from '../../src/builder/Builder.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { validateDefinition, type FormDefinition } from '../../src/core/index.js'

const definition: FormDefinition = { pages: [{ id: 'p1', questions: [
  { id: 'course', type: 'radio', label: 'Which course?', required: true, settings: { choices: [{ id: 'bread', label: 'Bread' }, { id: 'cake', label: 'Cake' }] } },
  { id: 'name', type: 'shortText', label: 'Name' },
  { id: 'agree', type: 'checkbox', label: 'I agree' },
] }] }
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const button = (name: string) => screen.getByRole('button', { name })

function open(form = definition, liveURL?: string) {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const { container } = render(<Builder initial={{ title: 'Course', definition: form, acceptingResponses: true, closesAt: null, template: false }} published changed={false} save={save} publish={save} liveURL={liveURL} />)
  return { container, saved: (check: (form: FormDefinition) => void) => waitFor(() => check(save.mock.lastCall![0].definition), { timeout: 3000 }) }
}
const violations = async (container: Element) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)

it('gives a question a name for links and hides it', async () => {
  const { saved, container } = open()
  await user.click(button('Edit “Which course?”'))
  await user.click(screen.getByRole('checkbox', { name: 'A link can answer this' }))
  const name = screen.getByRole('textbox', { name: 'Its name in the link' }) as HTMLInputElement
  expect(name.value).toBe('which-course')
  await user.clear(name)
  await user.type(name, 'course')
  await user.click(screen.getByRole('checkbox', { name: 'Hide it from visitors' }))
  expect(screen.queryByRole('checkbox', { name: 'Visitors must answer this' })).toBeNull()
  expect(screen.getByText('Hidden from visitors. A link answers it.')).toBeTruthy()
  await saved((form) => {
    expect(form.pages[0]!.questions[0]).toMatchObject({ link: 'course', hidden: true })
    expect(form.pages[0]!.questions[0]).not.toHaveProperty('required')
    expect(validateDefinition(form)).toEqual([])
  })
  expect(await violations(container)).toEqual([])
  await user.click(screen.getByRole('checkbox', { name: 'A link can answer this' }))
  await saved((form) => { expect(form.pages[0]!.questions[0]).not.toHaveProperty('hidden'); expect(form.pages[0]!.questions[0]).not.toHaveProperty('link') })
  await user.click(button('Edit “I agree”'))
  expect(screen.queryByRole('checkbox', { name: 'A link can answer this' })).toBeNull()
})

const linked: FormDefinition = { pages: [{ id: 'p1', questions: [{ ...definition.pages[0]!.questions[0]!, required: undefined, link: 'course', hidden: true }, { ...definition.pages[0]!.questions[1]!, link: 'name' }].map(({ required: _, ...rest }) => rest) }] }

it('writes the link', async () => {
  const { container } = open(linked, 'https://example.com/forms/7?lang=en#form')
  await user.click(button('Settings'))
  const link = screen.getByRole('textbox', { name: 'Your link' }) as HTMLInputElement
  expect(button('Copy')).toHaveProperty('disabled', true)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Which course?' }), 'Bread')
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ana B')
  expect(link.value).toBe('https://example.com/forms/7?lang=en&course=bread&name=Ana+B#form')
  await user.click(button('Copy'))
  expect(await navigator.clipboard.readText()).toBe(link.value)
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
  expect(await violations(container)).toEqual([])
})

it('tests the form as a link would open it', async () => {
  const { container } = open(linked)
  await user.click(button('Test'))
  const panel = screen.getByRole('complementary', { name: 'What’s happening' })
  await user.selectOptions(within(panel).getByRole('combobox', { name: 'Which course?' }), 'Cake')
  await waitFor(() => expect(within(panel).getByText('Cake', { selector: 'dd' })).toBeTruthy())
  await user.type(within(panel).getByRole('textbox', { name: 'Name' }), 'Ana')
  await waitFor(() => expect((within(screen.getByRole('main')).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Ana'))
  expect(document.activeElement).toBe(within(panel).getByRole('textbox', { name: 'Name' }))
  expect(await violations(container)).toEqual([])
})
