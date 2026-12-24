// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAYMENT_LABELS } from '../../src/server/payments.js'

vi.mock('@payloadcms/ui', () => ({}))
const { Inbox } = await import('../../src/admin/Responses.js')
const { PAYMENTS } = await import('../../src/admin/Money.js')
const { createRequest } = await import('../../src/admin/request.js')

const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
const definition = { places: { max: 5 }, payment: { currency: 'EUR', amount: 25, description: 'Course' }, pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }] }] }
const stripe = 'https://dashboard.stripe.com/test/payments/pi_1'
let docs: any[]
let sent: any[]
let asked: URLSearchParams[]
let paths: string[]
let link: () => Response
let user = userEvent.setup()
const about = (more: object) => ({ version: 9, status: 'new', createdAt: '2026-12-01T10:00:00Z', paymentAmount: 25, paymentCurrency: 'EUR', paymentTest: true, ...more })
beforeEach(() => {
  user = userEvent.setup()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  docs = [
    about({ id: 1, booking: 'confirmed', payment: 'unpaid', answers: { name: 'Ada' } }),
    about({ id: 2, booking: 'confirmed', payment: 'paid', paidAt: '2026-12-01T10:05:00Z', paymentLink: stripe, answers: { name: 'Grace' } }),
    about({ id: 3, booking: 'canceled', payment: 'paid', paymentLink: stripe, answers: { name: 'Joan' } }),
    about({ id: 4, booking: 'confirmed', payment: 'partlyRefunded', paymentRefunded: 10, paymentLink: stripe, answers: { name: 'Mary' } }),
    about({ id: 5, booking: 'confirmed', payment: undefined, paymentTest: undefined, answers: { name: 'Nobody' } }),
  ]
  sent = []
  asked = []
  paths = []
  link = () => Response.json({ ok: true, link: 'http://x/form/3?pf-payment=t' })
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    if (url.pathname.endsWith('/places')) return Response.json({ pools: [{ pool: 'form', max: 5, taken: 3 }] })
    if (url.pathname.endsWith('/payment') && method === 'POST') {
      const wanted = JSON.parse(body as string)
      sent.push([url.pathname, wanted])
      if (wanted.link) return link()
      docs[0] = { ...docs[0], payment: 'paid', paymentLink: stripe }
      return Response.json({ ok: true })
    }
    if (url.pathname === '/api/form-versions') return Response.json({ docs: [{ id: 9, number: 1, definition }] })
    if (url.pathname === '/api/form-deliveries') return Response.json({ docs: [] })
    if (/^\/api\/form-responses(\/attention)?$/.test(url.pathname)) { asked.push(url.searchParams); paths.push(url.pathname) }
    return Response.json({ docs, totalDocs: docs.length, totalPages: 1 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const open = async (name?: string, payments = true) => {
  const { container } = render(<Inbox form={3} settings={{ slugs, actions: [], encrypted: false, payments }} request={createRequest('/api')} adminPage={(path) => path} />)
  const cell = await screen.findByRole('cell', { name: name ?? 'Ada' })
  if (name) await user.click(cell)
  return container
}
const money = () => within(within(screen.getByRole('complementary', { name: 'Response' })).getByRole('group', { name: 'Payment' }))

describe('payments in the inbox', () => {
  it('shows how each one stands', async () => {
    const container = await open()
    const rows = screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(4, 6).map((cell) => cell.textContent))
    expect(rows).toEqual([['Not paid · €25.00', 'Kept until they pay'], ['Paid · €25.00', 'Has a place'], ['Paid, but no place · €25.00', 'Canceled'], ['Partly refunded · €25.00', 'Has a place'], ['', 'Has a place']])
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
  })

  it('says once that all of them are tests, and on each when some aren’t', async () => {
    await open()
    expect(screen.getByRole('columnheader', { name: 'Payment (test)' })).toBeTruthy()
    expect(within(screen.getByRole('table')).queryByText('Test')).toBeNull()
    cleanup()
    docs[0] = { ...docs[0], payment: 'paid', paymentTest: false }
    await open()
    expect(screen.getByRole('columnheader', { name: 'Payment' })).toBeTruthy()
    expect(within(screen.getByRole('table')).getAllByText('Test').length).toBeGreaterThan(0)
  })

  it('filters by it, also in the CSV file', async () => {
    await open()
    const filter = screen.getByRole('combobox', { name: 'Payment' })
    await user.selectOptions(filter, 'Not paid')
    await waitFor(() => expect(asked.at(-1)!.get('where[and][5][payment][equals]')).toBe('unpaid'))
    expect(screen.getByRole('link', { name: 'Download as CSV' }).getAttribute('href')).toContain('payment=unpaid')
    await user.selectOptions(filter, 'Needs attention')
    await waitFor(() => expect(paths.at(-1)).toBe('/api/form-responses/attention'))
    expect([...asked.at(-1)!.keys()].filter((key) => key.startsWith('where'))).toEqual(['where[and][0][form][equals]'])
    expect(screen.getByRole('link', { name: 'Download as CSV' }).getAttribute('href')).toContain('payment=attention')
    await user.selectOptions(filter, 'Paid, but no place')
    await waitFor(() => expect(asked.at(-1)!.get('where[and][5][payment][in]')).toBe('paid,partlyRefunded,disputed'))
    expect(asked.at(-1)!.get('where[and][6][booking][equals]')).toBe('canceled')
  })

  it('leads to Stripe, and says what to do about someone who paid too late', async () => {
    const container = await open('Joan')
    expect(money().getByText(/their payment came in too late\. Give them a place, or refund them in Stripe\./)).toBeTruthy()
    expect(money().getByRole('link', { name: 'Open in Stripe' }).getAttribute('href')).toBe(stripe)
    expect(money().getByText('Test payment')).toBeTruthy()
    expect(money().queryByRole('button', { name: 'Copy the link to pay' })).toBeNull()
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
    await user.click(screen.getByRole('cell', { name: 'Mary' }))
    expect(money().getByText('€10.00 given back.')).toBeTruthy()
  })

  it('says what to do about money nobody expected', async () => {
    const other = stripe.replace('pi_1', 'pi_2')
    Object.assign(docs[1], { paymentProblem: { kind: 'twice', link: other, reference: 'pi_2' } })
    Object.assign(docs[2], { paymentProblem: { kind: 'deleted' }, answers: {} })
    // Once the money is back, there is nothing left to do.
    Object.assign(docs[3], { payment: 'refunded', paymentProblem: { kind: 'deleted' } })
    await open('Grace')
    expect(screen.getAllByRole('row').slice(2, 5).map((row) => within(row).getAllByRole('cell')[4]!.textContent)).toEqual(['Paid twice · €25.00', 'Paid, but deleted · €25.00', 'Refunded · €25.00'])
    expect(money().getByText('They paid for this a second time. Refund one of the two payments in Stripe.')).toBeTruthy()
    expect(money().getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([stripe, other])
    await user.click(screen.getByRole('cell', { name: /Paid, but deleted/ }))
    expect(money().getByText(/^This payment came in after the response had been deleted/)).toBeTruthy()
  })

  it('says that a refund failed, and what to do', async () => {
    const failed = { amount: 25, known: ['re_1'], given: 0 }
    Object.assign(docs[1], { paymentProblem: { refund: failed } })
    Object.assign(docs[2], { paymentProblem: { refund: { ...failed, amount: 5 } } })
    Object.assign(docs[3], { paymentProblem: { refund: { ...failed, past: true } } })
    docs.push(about({ id: 8, booking: 'confirmed', payment: 'paid', paymentProblem: { kind: 'twice', refund: { ...failed, amount: 5 }, secondRefund: failed }, answers: { name: 'Lise' } }))
    docs.push(about({ id: 9, booking: 'confirmed', payment: 'paid', paymentProblem: { kind: 'deleted', refund: failed }, answers: {} }))
    docs.push(about({ id: 6, booking: 'confirmed', payment: 'disputed', paymentProblem: { refund: failed }, answers: { name: 'Edith' } }))
    docs.push(about({ id: 7, booking: 'confirmed', payment: 'paid', paymentProblem: { kind: 'twice', refund: { ...failed, past: true }, secondRefund: { ...failed, amount: 7 } }, answers: { name: 'Hedy' } }))
    const container = await open('Grace')
    expect(screen.getAllByRole('row').slice(2).map((row) => within(row).getAllByRole('cell')[4]!.textContent)).toEqual(['Refund failed · €25.00', 'Refund failed · €25.00', 'Partly refunded · €25.00', '', 'Paid twice · €25.00', 'Paid, but deleted · €25.00', 'Disputed · €25.00', 'Paid twice · €25.00'])
    expect(money().getByText(/^€25\.00 didn’t get through when you gave money back, so you still have it\. Pay it back another way, such as by bank transfer/)).toBeTruthy()
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id }) => id)).toEqual([])
    await user.click(screen.getByRole('cell', { name: 'Joan' }))
    expect(money().getByText(/^€5\.00 didn’t get through/)).toBeTruthy()
    expect(money().getByText('They also have no place. Instead of paying them back, you can give them one.')).toBeTruthy()
    // Stripe won't take another refund, so nothing may ask for one.
    const asksForOne = () => money().queryByText(/refund (it|them|one)/i)
    expect(asksForOne()).toBeNull()
    await user.click(screen.getByRole('cell', { name: 'Lise' }))
    expect(money().getByText(/^€30\.00 didn’t get through/)).toBeTruthy()
    expect(money().getByText(/^They paid for this twice/)).toBeTruthy()
    expect(asksForOne()).toBeNull()
    await user.click(screen.getByRole('cell', { name: /Paid, but deleted/ }))
    expect(money().getByText(/Open it in Stripe to see who paid\.$/)).toBeTruthy()
    expect(asksForOne()).toBeNull()
    await user.click(screen.getByRole('cell', { name: 'Mary' }))
    expect(money().getByText('A refund failed earlier. You’ve given that money back since.')).toBeTruthy()
    await user.click(screen.getByRole('cell', { name: 'Edith' }))
    expect(money().queryByText(/failed|get through/)).toBeNull()
    await user.click(screen.getByRole('cell', { name: 'Hedy' }))
    expect(money().getByText(/^€7\.00 didn’t get through/)).toBeTruthy()
  })

  it('passes on where to pay, and can ask Stripe again', async () => {
    await open('Ada')
    expect(money().getByText('We haven’t heard of a payment yet. Check with Stripe if they say that they paid.')).toBeTruthy()
    await user.click(money().getByRole('button', { name: 'Copy the link to pay' }))
    expect(await money().findByText('The link is copied.')).toBeTruthy()
    expect(await navigator.clipboard.readText()).toBe('http://x/form/3?pf-payment=t')
    await user.click(money().getByRole('button', { name: 'Check with Stripe now' }))
    expect(await money().findByText('This is what Stripe says right now.')).toBeTruthy()
    expect(money().getByText('Paid')).toBeTruthy()
    expect(sent).toEqual([['/api/form-responses/1/payment', { link: true }], ['/api/form-responses/1/payment', {}]])
  })

  it('says why there is no link', async () => {
    link = () => Response.json({ ok: false, errors: [{ message: 'No link here.' }] }, { status: 409 })
    await open('Ada')
    await user.click(money().getByRole('button', { name: 'Copy the link to pay' }))
    expect(await money().findByText('No link here.')).toBeTruthy()
  })

  it('warns that canceling gives no money back', async () => {
    await open('Grace')
    await user.click(screen.getByRole('button', { name: 'Cancel the place' }))
    expect(within(screen.getByRole('dialog')).getByText(/This doesn’t give the money back\. Refund it in Stripe\./)).toBeTruthy()
  })

  it('stays out of the way on a site without payments', async () => {
    docs = docs.map(({ payment, ...doc }) => doc)
    await open(undefined, false)
    expect(screen.queryByRole('columnheader', { name: 'Payment' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Payment' })).toBeNull()
  })

  it('uses the words of the CSV file', () => expect(PAYMENTS).toEqual(PAYMENT_LABELS))
})
