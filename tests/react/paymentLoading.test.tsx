// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { PayloadForm, type FormToShow } from '../../src/react/PayloadForm.js'

const loaded = vi.fn()
// As if someone went offline before this part of the page was there.
vi.mock('../../src/react/Payment.js', () => { loaded(); throw new Error('Failed to fetch dynamically imported module') })
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); loaded.mockClear() })

const form = (paid: boolean): FormToShow => ({
  id: 7, version: 1, ...(paid && { payment: { test: true } }),
  definition: { ...(paid && { payment: { amount: 25, currency: 'EUR', description: 'Course' } }), pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }] }] },
})

it('isn’t loaded by a form without a payment', async () => {
  render(<PayloadForm form={form(false)} send={async () => ({ ok: true })} />)
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('heading', { name: 'Thank you' })).toBeTruthy()
  expect(loaded).not.toHaveBeenCalled()
})

it('still shows the way to the payment page when it can’t be loaded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<PayloadForm form={form(true)} send={async () => ({ ok: true, payment: { token: '7.a.b', state: 'unpaid', amount: 25, currency: 'EUR', url: 'https://pay.example/1' } })} />)
  await userEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
  expect((await screen.findByRole('link', { name: 'Continue to payment' })).getAttribute('href')).toBe('https://pay.example/1')
  expect(screen.getByRole('status').textContent).toContain('We’ve got your answers.')
})
