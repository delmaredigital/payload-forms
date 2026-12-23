// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getLiveForm, type FormDefinition } from '../../src/index.js'
import { FormLoader } from '../../src/react/FormLoader.js'
import { PayloadForm } from '../../src/react/PayloadForm.js'
import { stripePayments } from '../../src/stripe/index.js'
import { createSite, type Site } from './fixture.js'
import { fakeStripe, type FakeStripe } from './fakeStripe.js'

/*
 * Someone pays on Stripe's page, and the form closes meanwhile. The page they
 * come back to is the one from the documentation, on a site that really runs.
 */

const KEY = 'sk_test_returning'
let stripe: FakeStripe
let site: Site
/** Stripe's events are still on their way. */
let late = false
const inEarnest = setTimeout
beforeAll(async () => {
  // jsdom brings its own, which isn't what Node's crypto gives.
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer) as typeof Uint8Array
  stripe = await fakeStripe()
  site = await createSite({ submissions: { rateLimit: false }, payments: stripePayments({ secretKey: KEY, webhookSecret: `whsec_${KEY}`, apiURL: stripe.url }) })
  for (const level of ['error', 'warn'] as const) site.payload.logger[level] = (() => undefined) as never
  stripe.listen(async (event) => { if (!late) await site.request('POST', '/forms/payments/webhook', undefined, { raw: event.body, headers: { 'stripe-signature': event.signature } }) })
  // The browser asks the site.
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
    const { status, body } = await site.request(init.method ?? 'GET', String(url).replace('/api', ''), init.body && JSON.parse(init.body))
    return Response.json(body, { status })
  })
})
afterAll(async () => { vi.unstubAllGlobals(); await stripe.close() })
afterEach(() => { late = false; vi.useRealTimers(); cleanup(); sessionStorage.clear(); history.replaceState(null, '', '/') })

const definition: FormDefinition = {
  payment: { amount: 25, currency: 'EUR', description: 'Bread course' }, confirmation: { title: 'See you soon' }, places: { max: 5 },
  pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Your secret name' }] }],
}
const WAYS: Record<string, object> = {
  'switched off': { acceptingResponses: false, _status: 'published' },
  'past its end': { closesAt: '2020-01-01T00:00:00.000Z', _status: 'published' },
  unpublished: { _status: 'draft' },
  'without a payment by now, and unpublished': { definition: { ...definition, payment: undefined }, _status: 'published' },
}
/** The way back from Stripe, and what closes the form meanwhile. */
async function leave(way: string, pays = true) {
  const { id } = await site.createForm({ definition })
  const { body } = await site.submit(id, { answers: { name: 'Ada' }, page: `http://localhost:3000/forms/${id}?utm=mail` })
  const session = stripe.session(body.payment.url.split('/').at(-1))
  if (pays) await stripe.pay(session.id)
  const update = (data: object) => site.payload.update({ collection: 'forms', id, data, overrideAccess: true } as never)
  if (way !== 'open') await update(WAYS[way]!)
  if (way.startsWith('without')) await update({ _status: 'draft' })
  const back = new URL(String(pays ? session.params.success_url : session.params.cancel_url))
  history.replaceState(null, '', back.pathname + back.search)
  return id
}
/** The page from the documentation. */
async function page(id: number | string) {
  const searchParams = Promise.resolve(Object.fromEntries(new URLSearchParams(location.search)))
  const form = await getLiveForm(site.payload, id, { searchParams })
  return form ? <PayloadForm form={form} fullPage /> : 'The site’s own not-found page'
}

for (const [name, show] of [['the page from the documentation', page], ['FormLoader', async (id: number | string) => <FormLoader id={id} />]] as const) {
  it.each(Object.keys(WAYS))(`${name} says that they paid when the form is %s, also after a reload`, async (way) => {
    const id = await leave(way)
    for (let i = 0; i < 2; i++) {
      render(await show(id))
      expect(await screen.findByRole('heading', { name: 'See you soon' })).toBeTruthy()
      expect(screen.getByText('Paid: €25.00')).toBeTruthy()
      cleanup()
    }
    expect(location.search).toMatch(/^\?utm=mail&pf-payment=[^&]+$/)
    expect(location.search).not.toContain('.paid')
  })

  it(`${name} says that they haven’t paid when they come back without paying`, async () => {
    render(await show(await leave('unpublished', false)))
    expect(await screen.findByRole('heading', { name: 'You haven’t paid yet' })).toBeTruthy()
    // Nobody can send other answers now.
    expect(screen.queryByRole('button', { name: 'Change my answers' })).toBeNull()
  })
}

describe.each(['open', ...Object.keys(WAYS)])('while Stripe’s event is late, a form that is %s', (way) => {
  const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000))
  /** Lets time fly until the page says so. The database needs real time in between. */
  const waitFor = async (name: string) => {
    for (let i = 0; i < 400 && !screen.queryByRole('heading', { name }); i++) { await wait(1); await act(() => new Promise<void>((next) => { inEarnest(next, 5) })) }
    vi.useRealTimers()
    expect(await screen.findByRole('heading', { name })).toBeTruthy()
  }
  const requests = () => stripe.requests.filter(({ method, path }) => method === 'GET' && path.startsWith('/v1/checkout/sessions/')).length
  it('still waits after a reload, and finds out from Stripe', async () => {
    late = true
    const id = await leave(way)
    const before = requests()
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
    for (let i = 0; i < 2; i++) {
      render(await page(id))
      expect(await screen.findByRole('heading', { name: 'Checking your payment…' })).toBeTruthy()
      await wait(3)
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
    expect(requests()).toBe(before)
    render(await page(id))
    await waitFor('See you soon')
    const [{ payment }] = (await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true })).docs as never as [{ payment: string }]
    expect(payment).toBe('paid')
  }, 30_000)

  it('believes Stripe, not the address, when nobody paid', async () => {
    const id = await leave(way, false)
    history.replaceState(null, '', location.href + '.paid')
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
    render(await page(id))
    expect(await screen.findByRole('heading', { name: 'Checking your payment…' })).toBeTruthy()
    await waitFor('You haven’t paid yet')
    expect(screen.getByRole('button', { name: 'Pay €25.00' })).toBeTruthy()
  }, 30_000)
})

it.each(Object.keys(WAYS))('a form that is %s stays closed for everyone else', async (way) => {
  const id = await leave(way)
  const other = (await site.createForm({ definition })).id
  const own = new URLSearchParams(location.search).get('pf-payment')!
  const [, response, signature] = own.split('.')
  const live = async (search: string) => (await site.request('GET', `/forms/${id}/live${search}`)).body
  const plain = await live('')
  expect(plain).toEqual({ ok: false, error: way === 'unpublished' || way.startsWith('without') ? 'notFound' : 'closed' })
  for (const wrong of [undefined, '', 'x', `${id}.${response}.x`, `${id}.x.${signature}`, `${other}.${response}.${signature}`, [own, own], own.slice(0, -8)]) {
    expect(await getLiveForm(site.payload, id, { searchParams: { 'pf-payment': wrong } }), String(wrong)).toBeNull()
    if (typeof wrong === 'string') expect(await live(`?pf-payment=${encodeURIComponent(wrong)}`)).toEqual(plain)
  }
  // Theirs opens no other form.
  await site.payload.update({ collection: 'forms', id: other, data: { _status: 'draft' }, overrideAccess: true } as never)
  expect(await getLiveForm(site.payload, other, { searchParams: { 'pf-payment': own } })).toBeNull()
  // Nor does it send anything.
  expect((await site.submit(id, { answers: { name: 'Eve' } })).body.ok).toBe(false)
})

it('doesn’t say “closed” before it knows how the payment went, and isn’t counted as a visit', async () => {
  const id = await leave('switched off')
  expect((await site.request('GET', `/forms/${id}/live${location.search}`)).body).toMatchObject({ closed: true })
  expect((await site.request('GET', `/forms/${id}/live${location.search}`)).body).not.toHaveProperty('insights')
  const html = renderToString(await page(id))
  expect(html).toContain('aria-busy="true"')
  expect(html).not.toContain('closed')
})
