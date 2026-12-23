// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder, type PaymentConnection, type SaveResult } from '../../src/builder/Builder.js'
import * as ops from '../../src/builder/ops.js'
import type { Draft } from '../../src/builder/useDraft.js'
import { defaultQuestionTypes as types, validateDefinition, type FollowUp, type FormDefinition } from '../../src/core/index.js'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'mail', type: 'email', label: 'Your email', required: true },
  { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 0 } },
  { id: 'total', type: 'calculation', label: 'Total', settings: { currency: 'EUR', parts: [{ question: 'people', each: 20 }] } },
] }] }
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const button = (name: string) => screen.getByRole('button', { name })
const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
const choose = (name: string, option: string) => user.selectOptions(screen.getByRole('combobox', { name }), option)

function open(more: Partial<Draft> = {}, props: { connection?: PaymentConnection; canPay?: boolean } = {}) {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const publish = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const checkPayments = vi.fn(async () => props.connection ?? { ready: true as const, test: true })
  const { container } = render(<Builder initial={{ title: 'Bread course', definition, acceptingResponses: true, closesAt: null, template: false, ...more }} published={false} changed save={save} publish={publish} canPay={props.canPay ?? true} checkPayments={checkPayments} />)
  const saved = (check: (draft: Draft) => void) => waitFor(() => check(save.mock.lastCall![0]), { timeout: 3000 })
  return { saved, publish, checkPayments, container }
}
const violations = async (container: Element) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)

describe('a payment in the builder', () => {
  it('starts with one check, and asks only for the price', async () => {
    const { saved, publish, container } = open()
    await user.click(button('Settings'))
    expect(screen.queryByRole('spinbutton', { name: 'Price' })).toBeNull()
    await user.click(box('People pay when they send this form'))
    expect(await screen.findByText(/No real money moves\. Pay with the card number 4242/)).toBeTruthy()
    expect(screen.getByText('Test payments')).toBeTruthy()
    await user.type(screen.getByRole('spinbutton', { name: 'Price' }), '25')
    await choose('Currency', 'US Dollar (USD)')
    await choose('Multiply the price by', 'The answer to “How many are you?”')
    await saved(({ definition }) => {
      expect(definition.payment).toEqual({ currency: 'USD', amount: 25, times: 'people', description: 'Bread course', email: 'mail' })
      expect(definition.pages[0]!.questions[1]!.settings).toEqual({ min: 1, integer: true })
      expect(validateDefinition(definition)).toEqual([])
    })
    expect(await violations(container)).toEqual([])
    await user.click(button('Publish'))
    expect(await screen.findByText('Your form is live. Its payments are only a test: no real money moves.')).toBeTruthy()
    expect(publish).toHaveBeenCalledOnce()
    await user.click(box('People pay when they send this form'))
    await saved(({ definition }) => expect(definition.payment).toBeUndefined())
  })

  it('takes the price from a calculation, or from what someone enters', async () => {
    const { saved } = open()
    await user.click(button('Settings'))
    await user.click(box('People pay when they send this form'))
    await user.click(button('A calculated price'))
    await saved(({ definition }) => expect(definition.payment).toMatchObject({ amountFrom: 'total', currency: 'EUR' }))
    // Visitors see the calculation in the currency they pay in.
    await choose('Currency', 'British Pound (GBP)')
    await saved(({ definition }) => { expect(definition.payment!.currency).toBe('GBP'); expect(definition.pages[0]!.questions[2]!.settings!.currency).toBe('GBP') })
    // Nobody has said yet whether half a person can come.
    await saved(({ definition }) => expect(validateDefinition(definition)).toMatchObject([{ id: 'people', message: 'The question “How many are you?” counts toward the price. Choose whether it takes whole numbers only or decimals too.' }]))
    await user.click(button('Build'))
    await user.click(screen.getByText('How many are you?', { selector: '.pfb-item__name' }))
    const kinds = within(screen.getByRole('group', { name: 'Numbers it takes' }))
    expect(kinds.queryByRole('button', { pressed: true })).toBeNull()
    await user.click(kinds.getByRole('button', { name: 'Decimals too' }))
    await saved(({ definition }) => { expect(definition.pages[0]!.questions[1]!.settings).toEqual({ min: 0, integer: false }); expect(validateDefinition(definition)).toEqual([]) })
    await user.click(kinds.getByRole('button', { name: 'Whole numbers only' }))
    await saved(({ definition }) => expect(definition.pages[0]!.questions[1]!.settings).toEqual({ min: 0, integer: true }))
    await user.click(button('Settings'))
    await user.click(button('What they enter'))
    await user.click(box('This is a donation'))
    await saved(({ definition }) => { expect(definition.payment).toMatchObject({ amountFrom: 'people', donation: true }); expect(definition.payment).not.toHaveProperty('amount') })
  })

  it('says when Stripe’s messages can’t be accepted', async () => {
    const warning = 'Stripe’s messages about payments reach this site, but it can’t accept them.'
    open({ definition: { ...definition, payment: { currency: 'EUR', amount: 5, description: 'x' } } }, { connection: { ready: true, test: true, warnings: [warning] } })
    await user.click(button('Settings'))
    expect(await screen.findByText(warning)).toBeTruthy()
    expect(screen.getByText(/No real money moves\. Pay with the card number 4242/)).toBeTruthy()
  })

  it('adds the question for the amount when there is none', async () => {
    const { saved } = open({ definition: { pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }] }] } })
    await user.click(button('Settings'))
    await user.click(box('People pay when they send this form'))
    await user.click(button('A calculated price'))
    expect(screen.getByText(/Add a question of the kind Calculation/)).toBeTruthy()
    await user.click(button('What they enter'))
    await user.click(button('Add one'))
    await saved(({ definition }) => {
      const [, question] = definition.pages[0]!.questions
      expect(question).toMatchObject({ type: 'number', label: 'How much would you like to give?', settings: { min: 0.5 } })
      expect(definition.payment!.amountFrom).toBe(question!.id)
      expect(validateDefinition(definition)).toEqual([])
    })
  })

  it('says why it can’t be published, and leads to the setting', async () => {
    const message = 'Stripe isn’t connected for this form yet. Ask your developer to add its keys, or remove the payment under Settings.'
    const { publish } = open({ definition: { ...definition, payment: { currency: 'EUR', amount: 10, description: 'Course' } } }, { connection: { ready: false, message } })
    await user.click(button('Publish'))
    const problems = await screen.findByRole('list', { name: 'Fix these before publishing' })
    expect(within(problems).getByText(message)).toBeTruthy()
    expect(publish).not.toHaveBeenCalled()
    await user.click(within(problems).getByRole('button', { name: 'Settings' }))
    expect(box('People pay when they send this form').checked).toBe(true)
    expect(screen.getAllByText(message)).toHaveLength(2)
    expect(screen.queryByText('Test payments')).toBeNull()
  })

  it('names what is unfinished', async () => {
    const { publish } = open({ definition: { ...definition, payment: { currency: 'EUR', amountFrom: 'gone' } } })
    await user.click(button('Publish'))
    expect(await screen.findByText('The question that says how much to pay is gone. Choose another one.')).toBeTruthy()
    expect(publish).not.toHaveBeenCalled()
  })

  it('isn’t offered where the site can’t take payments', async () => {
    open({}, { canPay: false })
    await user.click(button('Settings'))
    expect(screen.queryByRole('heading', { name: 'Payment' })).toBeNull()
  })

  it('says what happens to a place, and to a payment that comes too late', async () => {
    const { saved } = open({ definition: { ...definition, places: { max: 8 }, payment: { currency: 'EUR', amount: 10, description: 'Course' } } })
    await user.click(button('Settings'))
    expect((screen.getByRole('combobox', { name: 'Time to pay' }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('30 minutes')
    expect(screen.getByText(/“Paid, but no place”, and you give them a place or refund them in Stripe/)).toBeTruthy()
    await choose('Time to pay', '3 hours')
    await saved(({ definition }) => expect(definition.payment!.holdMinutes).toBe(180))
  })

  it('shows in the test what someone would pay, without sending anything', async () => {
    open({ definition: { ...definition, payment: { currency: 'EUR', amountFrom: 'total', description: 'Course' } } })
    await user.click(button('Test'))
    expect(screen.getByText('Nothing. The form is sent without a payment.')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'How many are you?' }), '2')
    const panel = screen.getByRole('complementary', { name: 'What’s happening' })
    expect(within(panel).getAllByText('€40.00').length).toBeGreaterThan(0)
  })

  it('decides when an email goes out, and puts the link to pay in it', async () => {
    const followUp: FollowUp = { id: 'f', type: 'email', to: { question: 'mail' }, subject: 'Hello', message: 'Pay here:' }
    const { saved } = open({ followUps: [followUp], definition: { ...definition, payment: { currency: 'EUR', amount: 10, description: 'Course' } } })
    await user.click(button('Settings'))
    await choose('How soon', 'As soon as they send the form')
    await choose('Insert an answer into the message', 'Link to pay')
    expect(within(screen.getByRole('combobox', { name: 'Insert an answer into the subject' })).queryByRole('option', { name: 'Link to pay' })).toBeNull()
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toContain('{{Link to pay}}')
    await saved(({ followUps }) => expect(followUps![0]).toMatchObject({ after: 'sending', message: expect.stringContaining('{{_payment}}') }))
    await choose('How soon', 'Once they have paid')
    await saved(({ followUps }) => expect(followUps![0]).not.toHaveProperty('after'))
  })
})

describe('setPayment', () => {
  it('keeps out what can’t go together', () => {
    const once = ops.setPayment(definition, { amount: 5, times: 'people', currency: 'EUR' }, types)
    expect(ops.setPayment(once, { amountFrom: 'total' }, types).payment).toEqual({ currency: 'EUR', amountFrom: 'total' })
    expect(ops.setPayment(ops.setPayment(once, { amountFrom: 'total' }, types), { amount: 9 }, types).payment).toEqual({ currency: 'EUR', amount: 9 })
  })
})
