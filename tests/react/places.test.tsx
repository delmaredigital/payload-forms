// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FormDefinition } from '../../src/core/index.js'
import { PayloadForm, type FormToShow, type SendResult } from '../../src/react/PayloadForm.js'

const definition = (places?: FormDefinition['places'], type = 'radio'): FormDefinition => ({
  ...(places && { places }),
  pages: [{ id: 'p', questions: [{ id: 'day', type, label: 'Day', settings: { choices: [{ id: 'mon', label: 'Monday', places: { max: 3 } }, { id: 'tue', label: 'Tuesday', places: { max: 3 } }] } }] }],
})
const form = (places: FormToShow['places'], settings?: FormDefinition['places'], type?: string): FormToShow => ({ id: 1, version: 1, definition: definition(settings, type), places })
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals() })
const show = (props: FormToShow, send: () => Promise<SendResult> = async () => ({ ok: true }), more = {}) => render(<PayloadForm form={props} send={send} {...more} />)

describe('places for visitors', () => {
  it('shows what is full and what is left', async () => {
    const { container } = show(form({ full: ['day:mon'], left: { form: 7, 'day:mon': 0, 'day:tue': 1 } }, { max: 10, showLeft: true }))
    expect(screen.getByText('7 places left')).toBeTruthy()
    expect((screen.getByRole('radio', { name: 'Monday (full)' }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('radio', { name: 'Tuesday (1 left)' }) as HTMLInputElement).disabled).toBe(false)
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id }) => id)).toEqual([])
    cleanup()
    show(form({ full: ['day:mon'] }, undefined, 'dropdown'))
    expect((screen.getByRole('option', { name: 'Monday (full)' }) as HTMLOptionElement).disabled).toBe(true)
    expect(screen.getByRole('option', { name: 'Tuesday' })).toBeTruthy()
  })

  it('says that it is full instead of letting someone fill it in for nothing', () => {
    show(form({ full: ['form'] }, { max: 1 }))
    expect(screen.getByRole('heading', { name: 'This is full' })).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('offers the waiting list, and says who is on it', async () => {
    const user = userEvent.setup()
    const onSent = vi.fn()
    show(form({ full: ['form', 'day:mon'] }, { max: 1, waitingList: true, waiting: { title: 'You are next' } }), async () => ({ ok: true, booking: 'waiting' }), { onSent })
    expect(screen.getByText(/still send the form to join the waiting list/)).toBeTruthy()
    await user.click(screen.getByRole('radio', { name: 'Monday (full, waiting list)' }))
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('heading', { name: 'You are next' })).toBeTruthy()
    expect(onSent).toHaveBeenCalledWith({ day: 'mon' }, { booking: 'waiting' })
  })

  it('asks for something else when a choice filled up in the meantime', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(form({ full: ['day:mon'] }))))
    show(form({ full: [] }), async () => ({ ok: false, error: 'invalidAnswers', answers: { day: { code: 'choiceFull' } } }))
    await user.click(screen.getByRole('radio', { name: 'Monday' }))
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('This is full. Pick something else.')).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Monday (full)' })).toBeTruthy())
    await user.click(screen.getByRole('radio', { name: 'Tuesday' }))
    expect(screen.queryByText('This is full. Pick something else.')).toBeNull()
  })

  it('lets someone take back an optional choice', async () => {
    const user = userEvent.setup()
    const send = vi.fn(async (_: unknown): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={form({ full: [] })} send={send} />)
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Monday' }))
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Monday' }))
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ answers: {} }))
  })

  it('ends when the last place went while someone filled it in', async () => {
    const user = userEvent.setup()
    show(form({ full: [] }, { max: 1 }), async () => ({ ok: false, error: 'full' }))
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('heading', { name: 'This is full' })).toBeTruthy()
  })
})
