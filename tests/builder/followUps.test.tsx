// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder } from '../../src/builder/Builder.js'
import { answerNames } from '../../src/builder/FollowUps.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { validateFollowUps, type FollowUp, type FormDefinition } from '../../src/core/index.js'

const definition: FormDefinition = { pages: [{ id: 'p1', questions: [
  { id: 'q1', type: 'shortText', label: 'Your name', required: true }, { id: 'q2', type: 'email', label: 'Email', required: true },
  { id: 'q3', type: 'radio', label: 'Meal?', settings: { choices: [{ id: 'a', label: 'Soup' }, { id: 'b', label: 'Salad' }] } }, { id: 'q4', type: 'shortText', label: 'Your name' },
] }] }
const actions = [{ name: 'person', label: 'Add to people', inputs: [{ name: 'name', label: 'Name', required: true }, { name: 'mail', label: 'Mail', required: true }] }]
const button = (name: string | RegExp) => screen.getByRole('button', { name })
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function open(draft: Partial<Draft> = {}) {
  const save = vi.fn(async (_: Draft) => ({ ok: true }) as const)
  const publish = vi.fn(async (_: Draft) => ({ ok: true }) as const)
  render(<Builder initial={{ title: 'Lunch', definition, acceptingResponses: true, followUps: [], ...draft }} published={false} changed save={save} publish={publish} actions={actions} me="me@example.com" />)
  await user.click(button('Settings'))
  return { save, publish, last: () => save.mock.lastCall![0].followUps! }
}

it('shows answers by their question and stores them by id', () => {
  const names = answerNames(definition.pages[0]!.questions, ({ label }) => label as string)
  const stored = 'Hi {{q1}} and {{q4}}, {{answers}} {{gone}}'
  expect(names.show(stored)).toBe('Hi {{Your name}} and {{Your name (2)}}, {{All answers}} {{gone}}')
  expect(names.store(names.show(stored))).toBe(stored)
})

describe('follow-ups in the builder', () => {
  it('sets up an email that works right away, with an answer and a rule', async () => {
    const { last } = await open()
    await user.click(button('Email your team'))
    const card = within(screen.getByRole('group', { name: 'Email your team' }))
    expect((card.getByRole('textbox', { name: 'Send it to' }) as HTMLTextAreaElement).value).toBe('me@example.com')
    await user.selectOptions(card.getByRole('combobox', { name: 'Insert an answer into the subject' }), 'Your name')
    await user.keyboard('!')
    await user.click(card.getByRole('button', { name: 'Only when…' }))
    await user.selectOptions(card.getByRole('combobox', { name: 'Question' }), 'Meal?')
    await waitFor(() => expect(last()).toEqual([{
      id: expect.any(String), type: 'email', to: { addresses: ['me@example.com'] }, subject: 'New response: Lunch {{q1}}!', message: 'Someone sent the form.\n\n{{answers}}', replyTo: 'q2',
      when: { match: 'all', conditions: [{ question: 'q3', operator: 'is', value: 'a' }] },
    }]), { timeout: 3000 })
    expect(validateFollowUps(last(), definition)).toEqual([])
  })

  it('offers whether someone has a place once something can be full', async () => {
    const option = (into: string) => within(screen.getByRole('combobox', { name: `Insert an answer into the ${into}` })).queryByRole('option', { name: 'Place or waiting list' })
    const email = (message: string): FollowUp[] => [{ id: 'f', type: 'email', to: { addresses: ['a@example.com'] }, subject: 'New', message }]
    await open({ followUps: email('Hello') })
    expect(option('subject')).toBeNull()
    cleanup()
    // Also when the limits are gone, so that people see what to take out.
    await open({ followUps: email('{{_place}}') })
    expect(option('subject')).toBeTruthy()
    cleanup()
    const limited = structuredClone(definition)
    limited.pages[0]!.questions[2]!.settings = { choices: [{ id: 'a', label: 'Soup', places: { max: 2 } }, { id: 'b', label: 'Salad' }] }
    const { last } = await open({ definition: limited, followUps: email('Hello') })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Insert an answer into the subject' }), 'Place or waiting list')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Insert an answer into the message' }), 'Place or waiting list')
    expect((screen.getByRole('textbox', { name: 'Subject' }) as HTMLInputElement).value).toBe('New {{Place or waiting list}}')
    await waitFor(() => expect(last()).toMatchObject([{ subject: 'New {{_place}}', message: expect.stringContaining('{{_place}}') }]), { timeout: 3000 })
    expect(validateFollowUps(last(), limited)).toEqual([])
  })

  it('connects an action’s inputs to questions with the same name', async () => {
    const { last } = await open()
    await user.click(button('Add to people'))
    await waitFor(() => expect(last()).toMatchObject([{ type: 'action', action: 'person', inputs: { name: 'q1' } }]), { timeout: 3000 })
  })

  it('does not publish what can’t work, and leads back to it', async () => {
    const { publish } = await open()
    await user.click(button('Add to people'))
    await user.click(button('Publish'))
    expect(publish).not.toHaveBeenCalled()
    expect(within(screen.getByRole('alert')).getByText(/choose the question for “Mail”/)).toBeTruthy()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mail' }), 'Email')
    await user.click(button('Publish'))
    await screen.findByText('Your form is live.')
  })

  it('shows a question that stopped fitting, so it can be cleared', async () => {
    cleanup()
    const save = vi.fn(async (_: Draft) => ({ ok: true }) as const)
    const dated = [{ name: 'crm', label: 'Send it', inputs: [{ name: 'day', label: 'Day', types: ['date'] }] }]
    render(<Builder initial={{ title: 'Lunch', definition, acceptingResponses: true, followUps: [{ id: 'f1', type: 'action', action: 'crm', inputs: { day: 'q1' } }] }} published={false} changed save={save} publish={save} actions={dated} />)
    await user.click(button('Settings'))
    const select = screen.getByRole('combobox', { name: 'Day (optional)' }) as HTMLSelectElement
    expect(select.selectedOptions[0]!.text).toBe('Your name (doesn’t fit)')
    await user.selectOptions(select, 'Leave empty')
    await waitFor(() => expect(save.mock.lastCall![0].followUps![0]).not.toHaveProperty('inputs.day'), { timeout: 3000 })
  })

  it('takes several addresses and names a wrong one', async () => {
    const { last } = await open()
    await user.click(button('Email your team'))
    const box = screen.getByRole('textbox', { name: 'Send it to' })
    await user.type(box, '{Enter}second@example.com{Enter}oops')
    expect(screen.getByText('“oops” is not an email address.')).toBeTruthy()
    await waitFor(() => expect((last()[0] as Extract<FollowUp, { type: 'email' }>).to).toEqual({ addresses: ['me@example.com', 'second@example.com', 'oops'] }), { timeout: 3000 })
  })

  it('has no accessibility problems', async () => {
    await open()
    for (const name of ['Email your team', 'Email the visitor', 'Add to people']) await user.click(button(name))
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
    expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`)).toEqual([])
  })
})
