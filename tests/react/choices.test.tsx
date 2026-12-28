// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Choice, Question } from '../../src/core/index.js'
import { PayloadForm, type FormToShow, type SendBody, type SendResult } from '../../src/react/PayloadForm.js'

/* Choices that come from a collection, and change while someone has the form open. */

const pottery: Choice = { id: '1', label: { en: 'Pottery', de: 'Töpfern' } }
const cooking: Choice = { id: '2', label: 'Cooking' }
const form = (choices: Choice[], question: Partial<Question> = {}, more: Partial<FormToShow> = {}): FormToShow => ({ id: 1, version: 1, definition: { pages: [
  { id: 'a', questions: [{ id: 'course', type: 'checkboxes', label: 'Course', settings: { choicesFrom: 'courses', choices }, ...question }] },
  { id: 'b', questions: [{ id: 'note', type: 'shortText', label: 'Note' }] },
] }, ...more })
const changed: SendResult = { ok: false, error: 'formChanged', answers: { course: { code: 'choiceGone' } } }
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); history.replaceState(null, '', '/') })
const live = (next: FormToShow) => vi.stubGlobal('fetch', vi.fn(async () => Response.json(next)))
const button = (name: string) => screen.getByRole('button', { name })
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })

describe('a visitor', () => {
  it('sends what they saw, in their language', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={form([pottery, cooking])} locale="de" send={send} />)
    await user.click(box('Töpfern'))
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ answers: { course: ['1'] }, shown: { course: { 1: { label: 'Töpfern', language: 'de' } } } })
    cleanup()
    render(<PayloadForm form={form([pottery])} send={send} />)
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(send.mock.lastCall![0]).not.toHaveProperty('shown')
  })

  it('goes back to the question when a course is gone, and keeps everything else', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true })).mockResolvedValueOnce(changed)
    render(<PayloadForm form={form([pottery, cooking])} send={send} />)
    await user.click(box('Pottery')); await user.click(box('Cooking'))
    await user.click(button('Continue')); await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Vegan'); live(form([cooking])); await user.click(button('Send'))
    expect(await screen.findByText('This is no longer available. Choose another one.')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Pottery' })).toBeNull()
    expect(box('Cooking').checked).toBe(true)
    // Said once, at the question.
    expect(screen.queryByText(/was updated while you had it open/)).toBeNull()
    await user.click(button('Continue'))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Note' }).value).toBe('Vegan')
    await user.click(button('Send'))
    expect(await screen.findByRole('heading', { name: 'Thank you' })).toBeTruthy()
    expect(send.mock.lastCall![0]).toMatchObject({ answers: { course: ['2'], note: 'Vegan' }, shown: { course: { 2: { label: 'Cooking' } } } })
  })

  it('looks again at what is called something else now, and can keep it', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true })).mockResolvedValueOnce(changed)
    render(<PayloadForm form={form([pottery], { type: 'radio' })} send={send} />)
    await user.click(screen.getByRole('radio', { name: 'Pottery' }))
    live(form([{ id: '1', label: 'Pottery, on Friday' }], { type: 'radio' }))
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(await screen.findByText('This has changed since you opened the form. Check it, then send again.')).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Pottery, on Friday' }).checked).toBe(true)
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(await screen.findByRole('heading', { name: 'Thank you' })).toBeTruthy()
    expect(send.mock.lastCall![0]).toMatchObject({ shown: { course: { 1: { label: 'Pottery, on Friday' } } } })
  })

  it('hears about it before sending when the form was loaded again for another reason', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true })).mockResolvedValueOnce({ ok: false, error: 'invalidAnswers', answers: { course: { code: 'choiceFull' } } })
    render(<PayloadForm form={form([pottery, cooking])} send={send} />)
    await user.click(box('Pottery')); await user.click(box('Cooking'))
    live(form([{ id: '1', label: 'Pottery, on Friday' }, cooking], {}, { places: { full: ['course:2'] } }))
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(await screen.findByText('This is full. Pick something else.')).toBeTruthy()
    // Also said of choices that have no number of their own in the form.
    await user.click(await screen.findByRole('checkbox', { name: 'Cooking (full)' }))
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Cooking (full)' }).disabled).toBe(true))
    // One thing at a time: this comes once they have dealt with the other.
    expect(await screen.findByText(/^This has changed since you opened the form/)).toBeTruthy()
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ shown: { course: { 1: { label: 'Pottery, on Friday' } } } })
  })

  it('isn’t signed up for nothing when the course came with the link', async () => {
    history.replaceState(null, '', '/?course=1')
    const user = userEvent.setup()
    render(<PayloadForm form={form([pottery, cooking], { type: 'radio', hidden: true, link: 'course' })} send={async () => changed} />)
    live(form([cooking], { type: 'radio', hidden: true, link: 'course' }))
    await user.click(button('Send'))
    expect(await screen.findByRole('heading', { name: 'This is no longer available' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it.each(['3', '3-abc', 'Dancing'])('hears at once that the course of their link is gone (%s), and nothing is sent', async (given) => {
    history.replaceState(null, '', `/?course=${given}`)
    render(<PayloadForm form={form([pottery, cooking], { type: 'radio', hidden: true, link: 'course' })} send={async () => changed} />)
    expect(await screen.findByRole('heading', { name: 'This is no longer available' })).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('isn’t signed up for only one of the two courses of their link', async () => {
    history.replaceState(null, '', '/?course=1,3')
    render(<PayloadForm form={form([pottery, cooking], { hidden: true, link: 'course' })} send={async () => changed} />)
    expect(await screen.findByRole('heading', { name: 'This is no longer available' })).toBeTruthy()
  })

  it('can pick another course when they see the question, and answers the form without a link', async () => {
    history.replaceState(null, '', '/?course=3')
    render(<PayloadForm form={form([pottery, cooking], { link: 'course' })} send={async () => changed} />)
    expect(box('Pottery').checked).toBe(false)
    cleanup()
    history.replaceState(null, '', '/')
    render(<PayloadForm form={form([pottery, cooking], { hidden: true, link: 'course' })} send={async () => changed} />)
    expect(screen.queryByRole('heading', { name: 'This is no longer available' })).toBeNull()
  })

  it('looks again when the price has changed, and sees the new total before sending', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true })).mockResolvedValueOnce({ ok: false, error: 'formChanged', answers: { course: { code: 'choiceChanged' } } })
    const priced = (price: number) => { const one = form([pottery], { type: 'radio' }); one.definition.pages[0]!.questions.push({ id: 'total', type: 'calculation', label: 'Total', settings: { currency: 'EUR', parts: [{ question: 'course', values: { 1: price } }] } }); one.definition.pages.pop(); return one }
    render(<PayloadForm form={priced(20)} send={send} />)
    await user.click(screen.getByRole('radio', { name: 'Pottery' }))
    expect(screen.getByText('€20.00')).toBeTruthy()
    live(priced(25))
    await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ shown: { course: { 1: { label: 'Pottery', price: 20 } } } })
    expect(await screen.findByText('This has changed since you opened the form. Check it, then send again.')).toBeTruthy()
    expect(screen.getByText('€25.00')).toBeTruthy()
    await user.click(button('Send'))
    expect(await screen.findByRole('heading', { name: 'Thank you' })).toBeTruthy()
    expect(send.mock.lastCall![0]).toMatchObject({ shown: { course: { 1: { price: 25 } } } })
  })

  it('isn’t told about a question that had nothing to choose by the time it first showed up', async () => {
    const user = userEvent.setup()
    const ruled = (choices: Choice[], version = 1) => { const one = form(choices, { showWhen: { match: 'all', conditions: [{ question: 'more', operator: 'isChecked' }] } }, { version }); one.definition.pages[0]!.questions.unshift({ id: 'more', type: 'checkbox', label: 'More' }); one.definition.pages.pop(); return one }
    const { rerender } = render(<PayloadForm form={ruled([pottery])} send={async () => changed} />)
    rerender(<PayloadForm form={ruled([], 2)} send={async () => changed} />)
    await user.click(box('More'))
    expect(screen.queryByText(/^There is nothing to choose/)).toBeNull()
  })

  it('isn’t shown an optional question that has nothing to choose, nor its empty page', () => {
    render(<PayloadForm form={form([])} send={async () => changed} />)
    expect(screen.queryByText('Course')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Note' })).toBeTruthy()
  })

  it.each(['radio', 'dropdown', 'checkboxes'])('sees that there is nothing to choose right now (%s)', async (type) => {
    render(<PayloadForm form={form([], { type, required: true })} send={async () => changed} />)
    expect(screen.getByText('There is nothing to choose right now. Please try again later.')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    await userEvent.setup().click(button('Continue'))
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
  })

  it('hears after a reload that something they picked is called something else', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={form([pottery, cooking])} send={send} />)
    await user.click(box('Pottery'))
    cleanup()
    render(<PayloadForm form={form([{ id: '1', label: 'Advanced Pottery' }, cooking])} send={send} />)
    expect(await screen.findByText(/^This has changed since you opened the form/)).toBeTruthy()
    expect(box('Advanced Pottery').checked).toBe(true)
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ shown: { course: { 1: { label: 'Advanced Pottery' } } } })
    // Nothing changed, so nothing is said.
    cleanup()
    render(<PayloadForm form={form([pottery])} send={send} />)
    await user.click(box('Pottery'))
    cleanup()
    render(<PayloadForm form={form([pottery])} send={send} />)
    expect(box('Pottery').checked).toBe(true)
    expect(screen.queryByText(/^This has changed/)).toBeNull()
  })

  it('hears about it on the page where they picked it, also when that comes later', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    const turned = (choices: Choice[]) => { const one = form(choices); one.definition.pages.reverse(); return one }
    render(<PayloadForm form={turned([pottery, cooking])} send={send} />)
    await user.click(button('Continue')); await user.click(box('Pottery'))
    cleanup()
    render(<PayloadForm form={turned([cooking])} send={send} />)
    expect(screen.queryByText(/^This is no longer available/)).toBeNull()
    await user.click(button('Continue'))
    expect(await screen.findByText(/^This is no longer available/)).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })

  it('hears about each of several, wherever they are', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true })).mockResolvedValueOnce(changed)
    const pair = (first: Choice[], second: Choice[]) => { const one = form(first); one.definition.pages[1]!.questions = [{ id: 'second', type: 'checkboxes', label: 'Second', settings: { choicesFrom: 'courses', choices: second } }]; return one }
    render(<PayloadForm form={pair([pottery], [cooking])} send={send} />)
    await user.click(box('Pottery')); await user.click(button('Continue')); await user.click(box('Cooking'))
    live(pair([], [{ id: '2', label: 'Cooking on Friday' }]))
    await user.click(button('Send'))
    expect(await screen.findByText(/^This is no longer available/)).toBeTruthy()
    await user.click(button('Continue'))
    expect(await screen.findByText(/^This has changed since you opened the form/)).toBeTruthy()
    expect(box('Cooking on Friday').checked).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ answers: {}, shown: { second: { 2: { label: 'Cooking on Friday' } } } })
  })

  it('finds out after a reload, and isn’t stuck with a box that isn’t there', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={form([pottery, cooking])} send={send} />)
    await user.click(box('Pottery')); await user.click(box('Cooking'))
    cleanup()
    render(<PayloadForm form={form([cooking])} send={send} />)
    expect(await screen.findByText('This is no longer available. Choose another one.')).toBeTruthy()
    await user.click(button('Continue')); await user.click(button('Send'))
    expect(send.mock.lastCall![0]).toMatchObject({ answers: { course: ['2'] } })
  })
})
