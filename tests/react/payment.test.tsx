// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payment } from '../../src/core/index.js'
import { FormLoader } from '../../src/react/FormLoader.js'
import type { PaymentToMake } from '../../src/react/returning.js'
import { PayloadForm, type FormToShow } from '../../src/react/PayloadForm.js'

const form = (payment: Partial<Payment> = { amount: 25 }, more: Partial<FormToShow> = {}): FormToShow => ({
  id: 7, version: 1, payment: { test: true },
  definition: { payment: { currency: 'EUR', description: 'Course', ...payment }, confirmation: { title: 'See you soon' }, pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }, { id: 'gift', type: 'number', label: 'Gift' }] }] },
  ...more,
})
const TOKEN = '7.abc.sig'
const paying = (more: Partial<PaymentToMake> = {}): PaymentToMake => ({ token: TOKEN, state: 'unpaid', amount: 25, currency: 'EUR', test: true, ...more })
/** What the server says next, by route. The last one stays. */
let says: { submit: unknown[]; payment: unknown[]; live: unknown[] }
const calls = vi.fn()
beforeEach(() => {
  history.replaceState(null, '', '/course?x=1')
  says = { submit: [], payment: [], live: [] }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
    const route = String(url).split('?')[0]!.split('/').at(-1) as keyof typeof says
    calls(route, init?.body && JSON.parse(init.body), url)
    const next = says[route].length > 1 ? says[route].shift() : says[route][0]
    if (next instanceof Error) throw next
    return Response.json(next, { status: (next as { ok?: boolean })?.ok === false ? 400 : 200 })
  }))
})
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); calls.mockClear() })
const heading = (name: string) => screen.findByRole('heading', { name })
const button = (name: string) => screen.getByRole('button', { name })
const status = (more?: Partial<PaymentToMake>) => ({ ok: true, payment: paying(more) })
const asked = () => calls.mock.calls.filter(([route]) => route === 'payment').map(([, body]) => body)

describe('paying', () => {
  it('says what it costs before anything is sent, then goes to the payment page', async () => {
    const user = userEvent.setup()
    const onSent = vi.fn()
    says.submit = [{ ok: true, payment: paying({ url: 'http://localhost:3000/course?x=1#stripe' }) }]
    const { container } = render(<PayloadForm form={form()} onSent={onSent} />)
    expect(screen.getByText(/You’ll pay €25.00 on the next page/)).toBeTruthy()
    expect(screen.getByText('Test mode: no real money moves.')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada')
    await user.click(button('Continue to payment'))
    expect(await heading('Taking you to the payment page…')).toBeTruthy()
    expect(location.hash).toBe('#stripe')
    expect(screen.getByRole('link', { name: 'Open the payment page' }).getAttribute('href')).toContain('#stripe')
    expect(calls.mock.calls[0]![1]).toMatchObject({ page: 'http://localhost:3000/course?x=1', answers: { name: 'Ada' } })
    expect(calls.mock.calls[0]![1]).not.toHaveProperty('amount')
    expect(onSent).toHaveBeenCalledWith({ name: 'Ada' }, { payment: { amount: 25, currency: 'EUR' } })
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id }) => id)).toEqual([])
  })

  it('shows the new price when it changed, and keeps the answers', async () => {
    const user = userEvent.setup()
    says.submit = [{ ok: false, error: 'formChanged' }, { ok: true, payment: paying({ amount: 40, url: 'http://localhost:3000/course?x=1#stripe' }) }]
    says.live = [form({ amount: 40 }, { version: 2 })]
    render(<PayloadForm form={form()} />)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada')
    await user.click(button('Continue to payment'))
    expect(await screen.findByText(/You’ll pay €40.00 on the next page/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('updated')
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Ada')
    expect(calls.mock.calls.filter(([route]) => route === 'submit')).toHaveLength(1)
    await user.click(button('Continue to payment'))
    expect(await heading('Taking you to the payment page…')).toBeTruthy()
    expect(calls.mock.calls.filter(([route]) => route === 'submit').at(-1)![1]).toMatchObject({ version: 2, answers: { name: 'Ada' } })
  })

  it('follows the amount someone enters, and sends without a payment when there is none', async () => {
    const user = userEvent.setup()
    says.submit = [{ ok: true }]
    render(<PayloadForm form={form({ amountFrom: 'gift' }, { payment: { test: false } })} locale="de" />)
    expect(button('Send')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'Gift' }), '12,5')
    expect(screen.getByText(/You’ll pay 12,50\s€/)).toBeTruthy()
    expect(screen.queryByText('Test mode: no real money moves.')).toBeNull()
    await user.clear(screen.getByRole('textbox', { name: 'Gift' }))
    await user.type(screen.getByRole('textbox', { name: 'Gift' }), '0.1')
    await user.click(button('Send'))
    expect(await screen.findByText(/The amount has to be at least 0,50/)).toBeTruthy()
    await user.clear(screen.getByRole('textbox', { name: 'Gift' }))
    await user.click(button('Send'))
    expect(await heading('See you soon')).toBeTruthy()
  })
})

describe('coming back', () => {
  const back = (token: string) => history.replaceState(null, '', `/course?x=1&pf-payment=${token}`)
  it('waits for the server to say that it’s paid', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onPaid = vi.fn()
    back(`${TOKEN}.paid`)
    says.payment = [status(), status(), status({ state: 'paid' })]
    const { container } = render(<StrictMode><PayloadForm form={form()} onPaid={onPaid} /></StrictMode>)
    expect(await heading('Checking your payment…')).toBeTruthy()
    expect(location.search).toBe('?x=1')
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(await heading('See you soon')).toBeTruthy()
    expect(screen.getByText('Paid: €25.00')).toBeTruthy()
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledWith({ amount: 25, currency: 'EUR', test: true })
    expect(sessionStorage).toHaveLength(0)
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id }) => id)).toEqual([])
  })

  it('says not to pay again when it takes long', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    back(`${TOKEN}.paid`)
    // Not even the server can find out for now.
    says.payment = [...Array<object>(10).fill(status()), { ok: false, error: 'unavailable' }]
    render(<PayloadForm form={form()} />)
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(await heading('Your payment hasn’t shown up yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Pay/ })).toBeNull()
    says.payment = [status({ state: 'paid' })]
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(button('Check again'))
    expect(await heading('See you soon')).toBeTruthy()
    expect(asked().at(-1)).toEqual({ token: TOKEN, check: true })
  })

  it.each<[string, Partial<FormToShow>]>([['open', {}], ['closed', { closed: true }]])('still waits after a reload when the form is %s, until the server knows', async (_, more) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onPaid = vi.fn()
    back(`${TOKEN}.paid`)
    says.payment = [status()]
    const load = () => render(<StrictMode><PayloadForm form={form(undefined, more)} onPaid={onPaid} /></StrictMode>)
    for (let i = 0; i < 3; i++) {
      load()
      await act(() => vi.advanceTimersByTimeAsync(8000))
      expect(await heading('Checking your payment…')).toBeTruthy()
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
    says.payment = [status({ state: 'paid' })]
    for (let i = 0; i < 2; i++) {
      load()
      if (i === 0 || more.closed) expect(await heading('See you soon')).toBeTruthy()
      else expect(await screen.findByRole('textbox', { name: 'Name' })).toBeTruthy()
      cleanup()
    }
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect(location.search).toBe(more.closed ? `?x=1&pf-payment=${TOKEN}` : '?x=1')
  })

  it.each<[string, Partial<FormToShow>, boolean]>([['open', {}, true], ['closed', { closed: true }, true], ['closed, on a shared computer', { closed: true }, false]])('offers to pay in the end when nobody paid, whatever the address says, and the form is %s', async (_, more, remember) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    back(`${TOKEN}.paid`)
    says.payment = [status()]
    const load = () => render(<PayloadForm form={form(undefined, more)} remember={remember} />)
    load()
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(await heading('Checking your payment…')).toBeTruthy()
    cleanup()
    load()
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(await heading('You haven’t paid yet')).toBeTruthy()
    expect(button('Pay €25.00')).toBeTruthy()
    expect(asked().filter(({ check }) => check)).toHaveLength(1)
    cleanup()
    // From here on there is nothing to wait for.
    load()
    expect(await heading('You haven’t paid yet')).toBeTruthy()
  })

  it('offers to pay right after a reload when it failed, or when they came back without paying', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    for (const [address, more, title] of [[`${TOKEN}.paid`, { state: 'failed' }, 'Your payment didn’t go through'], [TOKEN, {}, 'You haven’t paid yet']] as const) {
      back(`${TOKEN}.paid`)
      says.payment = [status()]
      render(<PayloadForm form={form()} />)
      expect(await heading('Checking your payment…')).toBeTruthy()
      cleanup()
      if (address === TOKEN) back(TOKEN)
      says.payment = [status(more)]
      for (let i = 0; i < 2; i++) {
        render(<PayloadForm form={form()} />)
        expect(await heading(title)).toBeTruthy()
        expect(button('Pay €25.00')).toBeTruthy()
        cleanup()
      }
      sessionStorage.clear()
    }
  })

  it('still waits when they look at another page and go back meanwhile', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    back(`${TOKEN}.paid`)
    says.payment = [status()]
    render(<PayloadForm form={form()} />)
    expect(await heading('Checking your payment…')).toBeTruthy()
    act(() => { dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(await heading('Checking your payment…')).toBeTruthy()
  })

  it('offers to pay, or to change the answers of this tab', async () => {
    const user = userEvent.setup()
    says.submit = [{ ok: true, payment: paying({ url: 'http://localhost:3000/course#stripe' }) }]
    render(<PayloadForm form={form()} />)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada')
    await user.click(button('Continue to payment'))
    await heading('Taking you to the payment page…')
    const first = calls.mock.calls[0]![1].key
    cleanup()
    back(TOKEN)
    says.payment = [status({ heldUntil: new Date(Date.now() + 60_000).toISOString() })]
    says.live = [form()]
    render(<PayloadForm form={form()} />)
    expect(await heading('You haven’t paid yet')).toBeTruthy()
    expect(screen.getByText(/Your place is kept until \d/)).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toContain('You haven’t paid yet'))
    await user.click(button('Change my answers'))
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Ada'))
    expect(asked().at(-1)).toEqual({ token: TOKEN, stop: true })
    await user.click(button('Continue to payment'))
    await heading('Taking you to the payment page…')
    // Another response: the first one stays unpaid.
    expect(calls.mock.calls.filter(([route]) => route === 'submit').at(-1)![1].key).not.toBe(first)
  })

  it('pays from an email, without the answers', async () => {
    const user = userEvent.setup()
    back(TOKEN)
    says.payment = [status(), { ok: false, error: 'unavailable' }, status({ url: 'http://localhost:3000/course?x=1#pay' })]
    render(<PayloadForm form={form()} />)
    await heading('You haven’t paid yet')
    expect(screen.queryByRole('button', { name: 'Change my answers' })).toBeNull()
    await user.click(button('Pay €25.00'))
    expect((await screen.findByRole('alert')).textContent).toContain('couldn’t be opened')
    await user.click(button('Pay €25.00'))
    await waitFor(() => expect(location.hash).toBe('#pay'))
    expect(asked().at(-1)).toEqual({ token: TOKEN, pay: true })
  })

  it.each<[Partial<PaymentToMake>, string, string[]]>([
    [{ state: 'processing' }, 'Your payment is on its way', []],
    [{ state: 'failed' }, 'Your payment didn’t go through', ['Pay €25.00']],
    [{ state: 'refunded' }, 'Your payment was refunded', []],
    [{ state: 'paid', place: 'missing' }, 'You’ve paid, but you don’t have a place', []],
    [{ state: 'unpaid', closed: true }, 'You can’t pay for this anymore', []],
    [{ state: 'unpaid', place: 'full' }, 'There are no places left', []],
    [{ state: 'unpaid', tooSmall: true }, 'This amount is too small to pay', []],
    [{ state: 'waiting' }, 'You’re on the waiting list', []],
  ])('says so for %j', async (more, title, buttons) => {
    back(TOKEN)
    says.payment = [status(more)]
    render(<PayloadForm form={form()} />)
    expect(await heading(title)).toBeTruthy()
    expect(screen.queryAllByRole('button').map(({ textContent }) => textContent)).toEqual(buttons)
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
  })

  it('leaves other forms on the page alone, and shows the form when the response is gone', async () => {
    back('8.abc.sig')
    render(<PayloadForm form={form()} />)
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy()
    expect(location.search).toContain('pf-payment=8.abc.sig')
    cleanup()
    back(TOKEN)
    says.payment = [{ ok: false, error: 'notFound' }]
    render(<PayloadForm form={form()} />)
    expect(await screen.findByRole('textbox', { name: 'Name' })).toBeTruthy()
    expect(sessionStorage).toHaveLength(0)
  })

  it('checks again after the back button of the browser', async () => {
    const user = userEvent.setup()
    says.submit = [{ ok: true, payment: paying({ url: 'http://localhost:3000/course#stripe' }) }]
    says.payment = [status()]
    render(<PayloadForm form={form()} />)
    await user.click(button('Continue to payment'))
    await heading('Taking you to the payment page…')
    act(() => { dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    expect(await heading('You haven’t paid yet')).toBeTruthy()
    expect(button('Change my answers')).toBeTruthy()
  })

  it('says that it can’t check instead of asking to pay', async () => {
    back(TOKEN)
    says.payment = [new Error('offline')]
    render(<PayloadForm form={form()} />)
    expect(await heading('We can’t check your payment right now')).toBeTruthy()
    says.payment = [status({ state: 'paid' })]
    await userEvent.setup().click(button('Check again'))
    expect(await heading('See you soon')).toBeTruthy()
  })

  it('also shows how it went when the form has closed since', async () => {
    back(TOKEN)
    says.live = [form({ amount: 25 }, { closed: true })]
    says.payment = [status({ state: 'paid' })]
    render(<FormLoader id={7} />)
    expect(await heading('See you soon')).toBeTruthy()
    expect(calls.mock.calls[0]![2]).toContain(`pf-payment=${TOKEN}`)
  })
})

it('pretends in the builder’s test', async () => {
  const user = userEvent.setup()
  render(<PayloadForm form={form()} isTest send={async () => ({ ok: true })} />)
  await user.click(button('Continue to payment'))
  expect(await heading('Here they would pay €25.00')).toBeTruthy()
  await user.click(button('Continue'))
  expect(await heading('See you soon')).toBeTruthy()
})
