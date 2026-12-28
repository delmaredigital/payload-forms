import { Stripe } from 'stripe'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getLiveForm, runFormTasks, type FollowUp, type FormDefinition, type FormsPluginOptions, type Payment } from '../../src/index.js'
import { stripePayments, type StripePaymentsOptions } from '../../src/stripe/index.js'
import { canHaveTransactions, createSite, key, type Site } from './fixture.js'
import { fakeStripe, type FakeEvent, type FakeStripe } from './fakeStripe.js'

const KEY = 'sk_test_main'
const HOME = 'http://localhost:3000/courses?utm=mail'
let stripe: FakeStripe
let site: Site
const mail = vi.fn(async (_: any) => undefined)
const errors: string[] = []

const payments = (more: Partial<StripePaymentsOptions> = {}) => stripePayments({ secretKey: KEY, webhookSecret: `whsec_${KEY}`, apiURL: stripe.url, ...more })
/** A site whose webhooks come in, as if it were on the internet. */
async function paidSite(options: FormsPluginOptions = {}, db: Parameters<typeof createSite>[1] = {}) {
  const made = await createSite({ submissions: { rateLimit: false }, payments: payments(), formURL: 'http://localhost:3000/form/:id', ...options }, db)
  made.payload.sendEmail = mail as never
  for (const level of ['error', 'warn'] as const) made.payload.logger[level] = ((entry: { msg: string }) => { errors.push(entry.msg) }) as never
  return made
}
const hook = (event: FakeEvent, on = site, path = '/forms/payments/webhook') => on.request('POST', path, undefined, { raw: event.body, headers: { 'stripe-signature': event.signature } })
const online = (on = site) => stripe.listen(async (event) => { const { status } = await hook(event, on); if (status !== 200) throw new Error(`The webhook answered ${status}.`) })

beforeAll(async () => { stripe = await fakeStripe(); site = await paidSite() })
afterAll(() => stripe.close())
afterEach(() => { vi.useRealTimers(); mail.mockClear(); errors.length = 0; stripe.trouble.length = 0; stripe.listen(undefined) })

const course = (payment: Partial<Payment> | undefined, places?: FormDefinition['places']): FormDefinition => ({
  ...(places && { places }), ...(payment && { payment: { currency: 'EUR', description: 'Bread course', ...payment } as Payment }),
  pages: [{ id: 'p', questions: [
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 1, integer: true } },
    { id: 'gift', type: 'number', label: 'How much do you want to give?', settings: { min: 0 } },
    { id: 'sum', type: 'calculation', label: 'Total', settings: { parts: [{ question: 'people', each: 12.5 }], ...(payment?.currency === undefined && { currency: 'EUR' }) } },
  ] }],
})
let count = 0
const answers = (more: object = {}) => ({ email: `person${++count}@example.com`, ...more })
const send = (id: unknown, more: object = {}, body: object = {}, on = site) => on.submit(id, { answers: answers(more), page: HOME, ...body })
const all = async (id: unknown, on = site) => (await on.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, sort: 'createdAt', showHiddenFields: true, overrideAccess: true } as never)).docs as any[]
const one = async (id: unknown, on = site) => { const docs = await all(id, on); expect(docs).toHaveLength(1); return docs[0] }
const editor = (on = site) => ({ as: on.tokens.editor })
const ask = async (id: unknown, token: string, more: object = {}, on = site) => (await on.request('POST', `/forms/${id}/payment`, { token, ...more })).body
const sessionIn = (url: string) => url.split('/').at(-1)!
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
const email = (subject: string, more: object = {}): FollowUp => ({ id: `f-${subject}`, type: 'email', to: { question: 'email' }, subject, message: 'Hello', ...more })
const subjects = () => mail.mock.calls.map(([{ subject }]) => subject)
const created = () => stripe.requests.filter(({ method, path }) => method === 'POST' && path === '/v1/checkout/sessions')

describe('a payment', () => {
  it('goes from the form to Stripe and is only paid once Stripe has said so', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25, times: 'people', email: 'email' }), followUps: [email('thanks'), email('hello', { after: 'sending' })] })
    const { body } = await send(id, { people: 3 }, { locale: 'de-AT', amount: 1, price: 1, currency: 'JPY', payment: { amount: 1 } })
    expect(body).toEqual({ ok: true, payment: { state: 'unpaid', amount: 75, currency: 'EUR', test: true, url: expect.stringContaining('/pay/cs_test_'), token: expect.any(String) } })
    const session = stripe.session(sessionIn(body.payment.url))
    const response = await one(id)
    expect(session).toMatchObject({
      amount_total: 7500, currency: 'eur', metadata: { payload_forms_response: response.id, payload_forms_form: String(id) },
      params: { mode: 'payment', customer_email: response.answers.email, locale: 'de', client_reference_id: response.id, adaptive_pricing: { enabled: 'false' }, line_items: { 0: { quantity: '1', price_data: { product_data: { name: 'Bread course' } } } }, payment_intent_data: { metadata: { payload_forms_response: response.id } } },
    })
    const back = new URL(String(session.params.success_url))
    expect([back.origin + back.pathname, back.searchParams.get('utm')]).toEqual(['http://localhost:3000/courses', 'mail'])
    expect(back.searchParams.get('pf-payment')).toBe(`${body.payment.token}.paid`)
    expect(new URL(String(session.params.cancel_url)).searchParams.get('pf-payment')).toBe(body.payment.token)
    expect(response).toMatchObject({ payment: 'unpaid', paymentAmount: 75, paymentCurrency: 'EUR', paymentTest: true, status: 'new' })
    expect(subjects()).toEqual(['hello'])

    await stripe.pay(session.id)
    // Nobody has told the site yet, and coming back proves nothing.
    expect((await ask(id, body.payment.token)).payment.state).toBe('unpaid')
    expect(subjects()).toEqual(['hello'])
    const event = stripe.events.at(-1)!
    expect((await hook(event)).status).toBe(200)
    const paid = await one(id)
    expect(paid).toMatchObject({ payment: 'paid', paymentReference: session.payment_intent, paymentLink: `https://dashboard.stripe.com/test/payments/${session.payment_intent}`, paidAt: expect.any(String) })
    expect(paid.paymentCheckAt ?? null).toBeNull()
    expect((await ask(id, body.payment.token)).payment).toEqual({ state: 'paid', amount: 75, currency: 'EUR', test: true })
    expect(subjects()).toEqual(['hello', 'thanks'])
    // The same event again, and two at once.
    await Promise.all([hook(event), hook(event)])
    expect(subjects()).toEqual(['hello', 'thanks'])
    expect(errors).toEqual([])
  })

  it('says nothing about a payment where there is none, and none where there is nothing to pay', async () => {
    const plain = await site.createForm({ definition: course(undefined) })
    expect((await send(plain.id)).body).toEqual({ ok: true })
    const { id } = await site.createForm({ definition: course({ amountFrom: 'gift', donation: true }), followUps: [email('thanks')] })
    expect((await send(id)).body).toEqual({ ok: true })
    expect((await send(id, { gift: 0 })).body).toEqual({ ok: true })
    expect((await all(id)).map(({ payment }) => payment ?? null)).toEqual([null, null])
    expect(subjects()).toEqual(['thanks', 'thanks'])
    const { body } = await send(id, { gift: 5 })
    expect(stripe.session(sessionIn(body.payment.url)).params).toMatchObject({ submit_type: 'donate' })
  })

  it('takes a calculation from the server and not from the browser', async () => {
    const { id } = await site.createForm({ definition: course({ amountFrom: 'sum' }) })
    const { body } = await send(id, { people: 3, sum: 1 })
    expect(body.payment.amount).toBe(37.5)
    expect(stripe.session(sessionIn(body.payment.url)).amount_total).toBe(3750)
  })

  it('refuses what is too little or too much at the question', async () => {
    const { id } = await site.createForm({ definition: course({ amountFrom: 'gift' }) })
    const before = created().length
    expect((await send(id, { gift: 0.2 })).body).toEqual({ ok: false, error: 'invalidAnswers', answers: { gift: { code: 'amountTooSmall', limit: 'EUR 0.5' } } })
    expect((await send(id, { gift: 1_000_000 })).body).toEqual({ ok: false, error: 'invalidAnswers', answers: { gift: { code: 'amountTooLarge', limit: 'EUR 999999.99' } } })
    expect(await all(id)).toEqual([])
    expect(created()).toHaveLength(before)
  })

  it.each([['JPY', 1500, 1500], ['ISK', 1500, 150_000], ['UGX', 20_000, 2_000_000], ['USD', 19.99, 1999], ['HUF', 990, 99_000]])('sends %s %d as %d', async (currency, amount, units) => {
    const { id } = await site.createForm({ definition: course({ amount, currency }) })
    const { body } = await send(id)
    expect(stripe.session(sessionIn(body.payment.url)).amount_total).toBe(units)
    online()
    await stripe.pay(sessionIn(body.payment.url))
    expect(await one(id)).toMatchObject({ payment: 'paid', paymentAmount: amount, paymentCurrency: currency })
  })
})

describe('a price that a link could change', () => {
  const code = { id: 'code', type: 'shortText', label: 'Code', link: 'code', hidden: true } as const
  const showWhen = { match: 'all', conditions: [{ question: 'code', operator: 'is', value: 'x' }] } as const
  const changes: Record<string, (form: FormDefinition) => void> = {
    'a hidden question in the calculation': (form) => { Object.assign(form.pages[0]!.questions[1]!, { hidden: true, link: 'people' }) },
    'the rule of a question': (form) => { form.pages[0]!.questions.unshift(code as never); Object.assign(form.pages[0]!.questions[2]!, { showWhen }) },
    'the rule of a page': (form) => { form.pages.unshift({ id: 'first', questions: [code as never, { id: 'name', type: 'shortText', label: 'Name' }] }); Object.assign(form.pages[1]!, { showWhen }) },
  }
  it.each(Object.keys(changes))('by %s is refused when publishing, and nobody pays it when it was stored before', async (how) => {
    const definition = course({ amountFrom: 'sum' })
    const open = structuredClone(definition)
    changes[how]!(open)
    await expect(site.createForm({ definition: open })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('The price depends on the hidden question') }] } })
    const { id } = await site.createForm({ definition })
    await site.payload.db.updateMany({ collection: 'form-versions', where: { form: { equals: id } }, data: { definition: open } } as never)
    expect((await send(id, { people: 1, code: 'x' })).body).toEqual({ ok: false, error: 'unavailable' })
    expect([await all(id), errors.join()]).toEqual([[], expect.stringContaining('could choose their own price')])
  })
})

describe('a number that counts toward the price', () => {
  const taking = (settings: object | undefined) => { const form = course({ amountFrom: 'sum' }); form.pages[0]!.questions[1]!.settings = settings as never; return form }
  it('is taken only as the owner allows it', async () => {
    const { id } = await site.createForm({ definition: taking({ min: 1, integer: true }) })
    const before = created().length
    for (const [people, code] of [[0.02, 'notWhole'], [0, 'tooSmall'], [-1, 'tooSmall']] as const) expect((await send(id, { people })).body, String(people)).toMatchObject({ ok: false, error: 'invalidAnswers', answers: { people: { code } } })
    expect([await all(id), created().length]).toEqual([[], before])
    // Half an hour is fine where the owner said so, and nothing is free unless they allow 0.
    const hours = await site.createForm({ definition: taking({ min: 0, integer: false }) })
    expect((await send(hours.id, { people: 0.5 })).body.payment.amount).toBe(6.25)
    expect((await send(hours.id, { people: 0 })).body).toEqual({ ok: true })
  })
  it('can’t be left open when publishing, and a stored form that did takes nothing', async () => {
    for (const settings of [undefined, { min: 0 }, { integer: true }]) await expect(site.createForm({ definition: taking(settings) })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('The question “How many are you?” counts toward the price') }] } })
    const { id } = await site.createForm({ definition: taking({ min: 1, integer: true }) })
    await site.payload.db.updateMany({ collection: 'form-versions', where: { form: { equals: id } }, data: { definition: taking(undefined) } } as never)
    expect((await send(id, { people: 0.05 })).body).toEqual({ ok: false, error: 'unavailable' })
    expect(await all(id)).toEqual([])
  })
})

describe('a price that changed', () => {
  const publish = (id: unknown, definition: FormDefinition) => site.payload.update({ collection: 'forms', id, data: { definition, _status: 'published' }, overrideAccess: true } as never)
  const sum = (each: number, more: object = {}): FormDefinition => {
    const form = course({ amountFrom: 'sum' })
    form.pages[0]!.questions[3]!.settings = { parts: [{ question: 'people', each }] }
    Object.assign(form.pages[0]!.questions[1]!, more)
    return form
  }
  it.each<[string, FormDefinition, FormDefinition]>([
    ['the price', course({ amount: 10 }), course({ amount: 25 })],
    ['a payment that wasn’t there before', course(undefined), course({ amount: 25 })],
    ['a payment that is gone', course({ amount: 10 }), course(undefined)],
    ['the currency', course({ amount: 10 }), course({ amount: 10, currency: 'USD' })],
    ['what it is multiplied by', course({ amount: 10 }), course({ amount: 10, times: 'people' })],
    ['a calculation', sum(10), sum(25)],
    ['when a question it comes from shows', sum(10), sum(10, { showWhen: { match: 'all', conditions: [{ question: 'email', operator: 'answered' }] } })],
  ])('is never the old one: %s', async (_, before, after) => {
    const { id } = await site.createForm({ definition: before })
    await publish(id, after)
    const count = created().length
    expect((await send(id, { people: 2 }, { version: 1 })).body).toEqual({ ok: false, error: 'formChanged' })
    expect(await all(id)).toEqual([])
    expect(created()).toHaveLength(count)
    expect((await send(id, { people: 2 }, { version: 2 })).body.ok).toBe(true)
  })

  it('doesn’t stop anyone when something else changed, and a response keeps what it was charged', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 10 }) })
    const other = course({ amount: 10 })
    other.pages[0]!.questions[2]!.label = 'Anything else?'
    await publish(id, other)
    const body = { answers: answers(), key: key(), page: HOME, version: 1 }
    const first = (await site.submit(id, body)).body
    expect(first.payment.amount).toBe(10)
    await publish(id, course({ amount: 25 }))
    // The answer got lost, and the browser sends the same again.
    const again = (await site.submit(id, body)).body
    expect(again.payment).toMatchObject({ amount: 10, url: first.payment.url })
    expect((await ask(id, first.payment.token, { pay: true })).payment).toMatchObject({ amount: 10, url: first.payment.url })
    online()
    await stripe.pay(sessionIn(first.payment.url))
    expect(await one(id)).toMatchObject({ payment: 'paid', paymentAmount: 10 })
  })

  it('and the time a place is held follows the form as it is now', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 10 }) })
    await publish(id, course({ amount: 10 }, { max: 5 }))
    const { payment } = (await send(id, {}, { version: 1 })).body
    expect(Date.parse(payment.heldUntil) - Date.now()).toBeLessThan(35 * 60_000)
  })
})

describe('exactly one charge', () => {
  it('on double clicks, retries, two tabs and the back button', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const body = { answers: answers(), key: key(), page: HOME }
    const replies = await Promise.all([1, 2, 3].map(() => site.submit(id, body)))
    const urls = new Set(replies.map(({ body }) => body.payment.url))
    expect(urls.size).toBe(1)
    const { token } = replies[0]!.body.payment
    const again = await Promise.all([ask(id, token, { pay: true }), ask(id, token, { pay: true }), site.submit(id, body).then(({ body }) => body)])
    expect(new Set(again.map(({ payment }) => payment.url))).toEqual(urls)
    const { id: response } = await one(id)
    expect(stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response)).toHaveLength(1)
    online()
    await stripe.pay(sessionIn([...urls][0]!))
    expect((await ask(id, token, { pay: true })).payment).toEqual({ state: 'paid', amount: 25, currency: 'EUR', test: true })
    expect((await site.submit(id, body)).body.payment).toMatchObject({ state: 'paid' })
    expect(stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response)).toHaveLength(1)
  })

  it('also when Stripe’s answer got lost, and the answers are kept when it can’t be reached', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    stripe.trouble.push('dropAfter', 'dropAfter', 'dropAfter')
    const { body } = await send(id)
    expect(body).toMatchObject({ ok: true, payment: { state: 'unpaid', token: expect.any(String) } })
    expect(body.payment.url).toBeUndefined()
    expect(errors.join()).toContain('could not open the payment page')
    expect((await ask(id, body.payment.token, { pay: true })).payment.url).toEqual(expect.any(String))
    const { id: response } = await one(id)
    expect(stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response)).toHaveLength(1)
  }, 20_000)

  it('minutes after Stripe couldn’t be reached, with the place still theirs', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.trouble.push('drop', 'drop', 'drop')
    const { body } = await send(id)
    expect(body).toMatchObject({ ok: true, booking: 'confirmed', payment: { state: 'unpaid', token: expect.any(String) } })
    expect(body.payment.url).toBeUndefined()
    // By now, the page that was asked for would close too soon for Stripe.
    later(3)
    const { payment } = await ask(id, body.payment.token, { pay: true })
    expect(payment).toMatchObject({ state: 'unpaid', url: expect.any(String) })
    expect(Date.parse(payment.heldUntil) - Date.now()).toBeGreaterThan(29 * 60_000)
    expect(await one(id)).toMatchObject({ booking: 'confirmed', paymentHold: 'held' })
    expect((await send(id)).body).toEqual({ ok: false, error: 'full' })
    online()
    await stripe.pay(sessionIn(payment.url))
    expect(await one(id)).toMatchObject({ payment: 'paid', booking: 'confirmed' })
  }, 20_000)

  it('also when Stripe made a page during the outage that nobody heard of', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.trouble.push('dropAfter', 'dropAfter', 'dropAfter')
    const { body } = await send(id)
    later(3)
    const { payment } = await ask(id, body.payment.token, { pay: true })
    const { id: response } = await one(id)
    // It is still the same page.
    expect(stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response).map(({ url }) => url)).toEqual([payment.url])
  }, 20_000)

  it('although Stripe keeps the answer to a request that went wrong', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    stripe.trouble.push('fail')
    expect((await send(id)).body.payment.url).toEqual(expect.any(String))
    stripe.trouble.push('fail', 'fail')
    const { body } = await send(id)
    expect(body.payment.url).toBeUndefined()
    expect((await ask(id, body.payment.token, { pay: true })).payment.url).toEqual(expect.any(String))
  }, 20_000)

  it('says to check the clock when it is wrong', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.clock = 10 * 60_000
    try {
      expect((await send(id)).body.payment.url).toBeUndefined()
      expect(errors.join()).toContain('Check the clock of this server')
    } finally { stripe.clock = 0 }
  })

  it('unless the amount is too small for the Stripe account, and says so', async () => {
    const own = { secretKey: 'sk_test_small', webhookSecret: 'whsec_sk_test_small' }
    const other = await paidSite({ payments: payments(own) })
    const { id } = await other.createForm({ definition: course({ amount: 0.3, currency: 'GBP' }, { max: 1 }) })
    const about = async () => (await other.request('GET', `/forms/${id}/payments`, undefined, { as: other.tokens.editor })).body
    expect(await about()).toEqual({ ready: true, test: true })
    const { body } = await send(id, {}, {}, other)
    expect(body).toMatchObject({ ok: true, payment: { state: 'unpaid', amount: 0.3, currency: 'GBP', tooSmall: true } })
    expect(body.payment.url).toBeUndefined()
    // Nobody keeps a place that can't be paid.
    expect((await one(id, other)).booking).toBe('canceled')
    expect(errors.join()).toContain('Stripe doesn’t take an amount as small as £0.30')
    expect((await about()).warnings).toEqual([expect.stringContaining('doesn’t take an amount this small')])
    expect((await ask(id, body.payment.token, { pay: true }, other)).payment.tooSmall).toBe(true)
    // It depends on the account and on the rates, so the next try can work.
    stripe.accountOf(own.secretKey).currency = 'gbp'
    expect((await ask(id, body.payment.token, { pay: true }, other)).payment).toMatchObject({ url: expect.any(String), heldUntil: expect.any(String) })
    await other.payload.update({ collection: 'forms', id, data: { definition: course({ amount: 5, currency: 'GBP' }, { max: 1 }) }, overrideAccess: true } as never)
    expect(await about()).toEqual({ ready: true, test: true })
  })

  it('with a new page only after the old one has expired', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const { body } = await send(id)
    const first = sessionIn(body.payment.url)
    await stripe.expire(first)
    expect(await one(id)).toMatchObject({ payment: 'unpaid' })
    const { payment } = await ask(id, body.payment.token, { pay: true })
    const second = sessionIn(payment.url)
    expect(second).not.toBe(first)
    await stripe.pay(second)
    // The old event comes late.
    await hook(stripe.events.find(({ type, body }) => type === 'checkout.session.expired' && body.includes(first))!)
    expect(await one(id)).toMatchObject({ payment: 'paid' })
  })

  it('stops the payment page when the visitor wants to change their answers', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { body } = await send(id)
    expect((await ask(id, body.payment.token, { stop: true })).payment.state).toBe('unpaid')
    expect(stripe.session(sessionIn(body.payment.url)).status).toBe('expired')
    // Someone who paid in another tab a moment before hears that.
    const other = (await send(id)).body.payment
    await stripe.pay(sessionIn(other.url))
    expect((await ask(id, other.token, { stop: true })).payment.state).toBe('paid')
  })
})

describe('the webhook', () => {
  it('refuses what isn’t signed, is signed with something else, is old or was changed', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { body } = await send(id)
    await stripe.pay(sessionIn(body.payment.url))
    const event = stripe.events.at(-1)!
    const account = stripe.accountOf(KEY)
    const session = JSON.parse(event.body).data.object
    expect((await hook({ ...event, signature: '' })).status).toBe(400)
    expect((await hook(stripe.eventFor(account, event.type, session, { secret: 'whsec_other' }))).status).toBe(400)
    expect((await hook(stripe.eventFor(account, event.type, session, { at: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(400)
    // The same content with other spaces: the signature is for the raw body.
    expect((await hook({ ...event, body: JSON.stringify(JSON.parse(event.body)) })).status).toBe(400)
    expect((await one(id)).payment).toBe('unpaid')
    // A real payment can't count for a test key.
    expect((await hook(stripe.eventFor(account, event.type, session, { livemode: true }))).status).toBe(200)
    expect((await one(id)).payment).toBe('unpaid')
    expect((await hook(event)).status).toBe(200)
    expect((await one(id)).payment).toBe('paid')
  })

  it('says what is wrong when Stripe sends the short format', async () => {
    const body = JSON.stringify({ id: 'evt_1', object: 'v2.core.event', type: 'v1.checkout.session.completed', livemode: false, related_object: { id: 'cs_test_1', type: 'checkout.session', url: '/v1/checkout/sessions/cs_test_1' } })
    const thin = (secret: string) => ({ body, signature: Stripe.webhooks.generateTestHeaderString({ payload: body, secret }) }) as FakeEvent
    expect(await hook(thin('whsec_other'))).toMatchObject({ status: 400 })
    expect(errors.join()).not.toMatch(/Snapshot/)
    expect(await hook(thin(stripe.accountOf(KEY).webhookSecret))).toMatchObject({ status: 400, body: { ok: false } })
    expect(errors.at(-1)).toMatch(/“Thin”.*“Snapshot”/)
  })

  it('tells the team when messages from Stripe can’t be accepted, and asks Stripe soon', async () => {
    const other = await paidSite()
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    const about = async () => (await other.request('GET', `/forms/${id}/payments`, undefined, { as: other.tokens.editor })).body
    const { payment } = (await send(id, {}, {}, other)).body
    await stripe.pay(sessionIn(payment.url))
    const event = stripe.events.at(-1)!
    // Anyone can send something with a wrong signature. That says nothing about ours.
    const made = (session: object) => hook(stripe.eventFor(stripe.accountOf(KEY), 'checkout.session.completed', session, { secret: 'whsec_wrong' }), other)
    const session = JSON.parse(event.body).data.object
    for (const forged of [{ ...session, id: 'cs_test_guess' }, { ...session, metadata: {} }]) expect((await made(forged)).status).toBe(400)
    await runFormTasks(other.payload)
    expect([await about(), (await one(id, other)).payment]).toEqual([{ ready: true, test: true }, 'unpaid'])
    expect((await made(session)).status).toBe(400)
    // It proves nothing, so nothing changes before Stripe has said so itself.
    expect((await one(id, other)).payment).toBe('unpaid')
    expect(await about()).toEqual({ ready: true, test: true, warnings: [expect.stringContaining('check the webhook secret')] })
    await runFormTasks(other.payload)
    expect((await one(id, other)).payment).toBe('paid')
    // Once one arrives as it should, there is nothing left to warn about.
    expect((await hook(event, other)).status).toBe(200)
    expect(await about()).toEqual({ ready: true, test: true })
  })

  it('believes what Stripe says now, not what an event says', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { body } = await send(id)
    const session = stripe.session(sessionIn(body.payment.url))
    // As if it were paid: signed, but it isn't so.
    expect((await hook(stripe.eventFor(stripe.accountOf(KEY), 'checkout.session.completed', { ...session, status: 'complete', payment_status: 'paid' }))).status).toBe(200)
    expect((await one(id)).payment).toBe('unpaid')
  })

  it('leaves other payments on the same account alone, and asks for the event again when something fails', async () => {
    const account = stripe.accountOf(KEY)
    expect((await hook(stripe.eventFor(account, 'checkout.session.completed', { object: 'checkout.session', id: 'cs_other', metadata: {} }))).body).toEqual({ ok: true })
    expect((await hook(stripe.eventFor(account, 'checkout.session.completed', { object: 'checkout.session', metadata: { payload_forms_response: '../x' } }))).body).toEqual({ ok: true })
    expect((await hook(stripe.eventFor(account, 'invoice.paid', { object: 'invoice' }))).body).toEqual({ ok: true })
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { body } = await send(id)
    await stripe.pay(sessionIn(body.payment.url))
    stripe.trouble.push('fail', 'fail', 'fail')
    expect((await hook(stripe.events.at(-1)!)).status).toBe(500)
    expect((await one(id)).payment).toBe('unpaid')
    expect((await hook(stripe.events.at(-1)!)).status).toBe(200)
    expect((await one(id)).payment).toBe('paid')
  }, 20_000)

  it('shows refunds and disputes, in any order', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const { body } = await send(id)
    const session = sessionIn(body.payment.url)
    await stripe.pay(session)
    const paidEvent = stripe.events.at(-1)!
    const part = await stripe.refund(session, 1000)
    expect(await one(id)).toMatchObject({ payment: 'partlyRefunded', paymentRefunded: 10, paymentAmount: 25 })
    await hook(paidEvent)
    expect((await one(id)).payment).toBe('partlyRefunded')
    await stripe.refundFails(part)
    expect((await one(id)).payment).toBe('paid')
    expect((await one(id)).paymentRefunded ?? null).toBeNull()
    await stripe.dispute(session)
    expect((await one(id)).payment).toBe('disputed')
    await stripe.dispute(session, 'won')
    expect((await one(id)).payment).toBe('paid')
    await stripe.dispute(session, 'lost')
    expect((await one(id)).payment).toBe('disputeLost')
    const other = (await send(id)).body.payment
    await stripe.pay(sessionIn(other.url))
    await stripe.refund(sessionIn(other.url))
    expect((await all(id)).map(({ payment }) => payment)).toEqual(['disputeLost', 'refunded'])
    expect((await ask(id, other.token)).payment.state).toBe('refunded')
  })

  it('finds the response of a refund whose payment it hasn’t heard of yet', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { body } = await send(id)
    await stripe.pay(sessionIn(body.payment.url))
    await stripe.refund(sessionIn(body.payment.url))
    await hook(stripe.events.at(-1)!)
    expect((await one(id)).payment).toBe('refunded')
    await hook(stripe.events.at(-3)!)
    expect((await one(id)).payment).toBe('refunded')
  })

  it('shows a dispute that Stripe tells about before the payment, and a refund that fails minutes later', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }), followUps: [email('thanks')] })
    online()
    const { body } = await send(id)
    const from = stripe.events.length
    await stripe.pay(sessionIn(body.payment.url), { disputed: true })
    expect(stripe.events.slice(from).map(({ type }) => type)).toEqual(['charge.dispute.created', 'checkout.session.completed'])
    expect((await one(id)).payment).toBe('disputed')
    expect(subjects()).toEqual(['thanks'])
    const other = await site.createForm({ definition: course({ amount: 25 }) })
    const session = sessionIn((await send(other.id)).body.payment.url)
    await stripe.pay(session)
    const refund = await stripe.refund(session)
    expect((await one(other.id)).payment).toBe('refunded')
    later(2)
    await stripe.refundFails(refund)
    expect(await one(other.id)).toMatchObject({ payment: 'paid', paymentRefunded: null })
  })

  describe('a refund that fails', () => {
    const failures = () => errors.filter((message) => /a refund for response/.test(message))
    /** Someone who has paid €25. */
    const paidOne = async (max?: number) => {
      const { id } = await site.createForm({ definition: course({ amount: 25 }, max ? { max } : undefined) })
      const session = sessionIn((await send(id)).body.payment.url)
      await stripe.pay(session)
      const { id: response } = await one(id)
      return { id, session, check: () => site.request('POST', `/form-responses/${response}/payment`, {}, editor()), refund: async () => (await one(id)).paymentProblem?.refund }
    }

    it.each(['an event', 'asking Stripe'])('says so once, however often %s brings it up, until another one is made', async (way) => {
      const events = way === 'an event'
      if (events) online()
      const { id, session, check, refund } = await paidOne(5)
      const news = async () => { if (!events) await check() }
      const first = await stripe.refund(session)
      await news()
      expect(await one(id)).toMatchObject({ payment: 'refunded', paymentRefunded: 25 })
      expect((await one(id)).paymentProblem ?? null).toBeNull()
      later(2)
      await stripe.refundFails(first)
      const failed = stripe.events.at(-1)!
      await news()
      expect(await one(id)).toMatchObject({ payment: 'paid', paymentRefunded: null, paymentAmount: 25, booking: 'confirmed', paymentProblem: { refund: { amount: 25 } } })
      expect((await refund()).past).toBeUndefined()
      // Twice, at once, and out of order.
      await Promise.all([...stripe.events.slice(-3), failed].map((event) => hook(event)))
      await check()
      expect(failures()).toEqual([expect.stringMatching(/a refund for response .+ failed \(expired_or_canceled_card\), so €25\.00 hasn’t reached them\. Pay it back another way.+https:\/\/dashboard\.stripe\.com\/test\/payments\/pi_/)])
      const second = await stripe.refund(session)
      await news()
      await hook(failed)
      expect(await one(id)).toMatchObject({ payment: 'refunded', paymentRefunded: 25, booking: 'confirmed', paymentProblem: { refund: { amount: 0, past: true } } })
      expect(failures()).toHaveLength(1)
      // That one fails as well.
      await stripe.refundFails(second)
      await news()
      expect((await one(id)).payment).toBe('paid')
      expect((await refund()).past).toBeUndefined()
      expect(failures()).toHaveLength(2)
    }, 20_000)

    it('isn’t made up for by another part that was given back before it failed', async () => {
      online()
      const { id, session, refund } = await paidOne()
      const first = await stripe.refund(session, 1000)
      await stripe.refund(session, 1000)
      await stripe.refundFails(first)
      expect(await one(id)).toMatchObject({ payment: 'partlyRefunded', paymentRefunded: 10 })
      expect(await refund()).toMatchObject({ amount: 10 })
      expect((await refund()).past).toBeUndefined()
      // Only part of it so far.
      await stripe.refund(session, 400)
      expect(await refund()).toMatchObject({ amount: 6 })
      expect((await refund()).past).toBeUndefined()
      await stripe.refund(session, 600)
      expect(await refund()).toMatchObject({ amount: 0, past: true })
    })

    it.each(['one by one', 'all at once', 'the second before we knew of it'])('counts everything that is still here when two fail, and we hear of them %s', async (way) => {
      const { id, session, check, refund } = await paidOne()
      const news = async () => { if (way === 'one by one') await check() }
      const first = await stripe.refund(session, 1000)
      if (way !== 'all at once') await check()
      const second = await stripe.refund(session, 1000)
      await news()
      await stripe.refundFails(first)
      await news()
      if (way === 'one by one') expect(await refund()).toMatchObject({ amount: 10 })
      await stripe.refundFails(second)
      await check()
      expect(await one(id)).toMatchObject({ payment: 'paid', paymentRefunded: null })
      expect(await refund()).toMatchObject({ amount: 20 })
      expect(failures().at(-1)).toContain('€20.00 hasn’t reached them')
      const known = failures().length
      await check()
      expect(failures()).toHaveLength(known)
      // Another reason, and another card that takes it: only the rest is left.
      await stripe.refund(session, 500)
      await check()
      expect(await refund()).toMatchObject({ amount: 15 })
    })

    it('never says that more is left than they paid', async () => {
      online()
      const { session, refund } = await paidOne()
      for (let i = 0; i < 2; i++) await stripe.refundFails(await stripe.refund(session, 2000))
      expect((await refund()).amount).toBeLessThanOrEqual(25)
    })

    it('is past when we only hear of it after another one was made', async () => {
      const { id, session, check, refund } = await paidOne()
      await stripe.refundFails(await stripe.refund(session, 1000))
      await stripe.refund(session, 1000)
      await check()
      expect(await one(id)).toMatchObject({ payment: 'partlyRefunded', paymentRefunded: 10 })
      expect(await refund()).toMatchObject({ amount: 0, past: true })
      expect(failures()).toEqual([])
    })

    it('stays known while the key may not read refunds', async () => {
      online()
      const { session, check, refund } = await paidOne()
      await stripe.refundFails(await stripe.refund(session))
      const { denied } = stripe.accountOf(KEY)
      denied.add('refunds')
      try { await check(); expect(await refund()).toMatchObject({ amount: 25 }) } finally { denied.delete('refunds') }
      expect(failures()).toHaveLength(1)
    })
  })

  it('shows what is paid when the key may not read the rest, and names the permission', async () => {
    const own = { secretKey: 'rk_test_less', webhookSecret: 'whsec_rk_test_less' }
    const { denied } = stripe.accountOf(own.secretKey)
    denied.add('disputes')
    const other = await paidSite({ payments: payments(own) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    const about = async () => (await other.request('GET', `/forms/${id}/payments`, undefined, { as: other.tokens.editor })).body
    // Before anyone has paid or asked for their money back.
    expect(errors.join()).toContain('because it lacks these permissions: Disputes (Read).')
    expect(await about()).toEqual({ ready: true, test: true, warnings: [expect.stringContaining('these permissions: Disputes (Read).')] })
    online(other)
    const first = sessionIn((await send(id, {}, {}, other)).body.payment.url)
    await stripe.pay(first, { disputed: true })
    expect((await one(id, other)).payment).toBe('paid')
    const { id: response } = await one(id, other)
    const check = () => other.request('POST', `/form-responses/${response}/payment`, {}, { as: other.tokens.editor })
    expect((await check()).status).toBe(200)
    expect(errors.join()).toContain('lacks the permission Disputes (Read)')
    later(1)
    denied.clear()
    expect(await about()).toEqual({ ready: true, test: true })
    await check()
    expect((await one(id, other)).payment).toBe('disputed')
    // What was known before stays.
    denied.add('disputes')
    await check()
    expect((await one(id, other)).payment).toBe('disputed')
    denied.clear()
    vi.useRealTimers()
    const second = await other.createForm({ definition: course({ amount: 25 }) })
    const session = sessionIn((await send(second.id, {}, {}, other)).body.payment.url)
    for (const permission of ['payment_intents', 'refunds', 'disputes'] as const) denied.add(permission)
    await stripe.pay(session)
    expect(await one(second.id, other)).toMatchObject({ payment: 'paid', paymentAmount: 25 })
    denied.clear()
    await stripe.refund(session, 1000)
    denied.add('refunds')
    await hook(stripe.events.at(-1)!, other)
    expect(await one(second.id, other)).toMatchObject({ payment: 'partlyRefunded', paymentRefunded: 10 })
    expect(errors.join()).not.toContain('rk_test')
  })

  it('waits for a bank that takes its time', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }), followUps: [email('thanks')] })
    online()
    const { body } = await send(id)
    const session = sessionIn(body.payment.url)
    await stripe.pay(session, { later: true })
    expect(await one(id)).toMatchObject({ payment: 'processing', booking: 'confirmed' })
    expect((await ask(id, body.payment.token)).payment.state).toBe('processing')
    expect(subjects()).toEqual([])
    // Hours later, the place is still theirs.
    later(300)
    await runFormTasks(site.payload)
    expect(await one(id)).toMatchObject({ payment: 'processing', booking: 'confirmed' })
    expect((await send(id)).body).toEqual({ ok: false, error: 'full' })
    vi.useRealTimers()
    await stripe.arrive(session)
    expect((await one(id)).payment).toBe('paid')
    expect(subjects()).toEqual(['thanks'])
  })

  it('gives the place back when the bank refuses, and lets them try again', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    online()
    const { body } = await send(id)
    await stripe.pay(sessionIn(body.payment.url), { later: true })
    await stripe.arrive(sessionIn(body.payment.url), false)
    expect(await one(id)).toMatchObject({ payment: 'failed', booking: 'canceled' })
    const { payment } = await ask(id, body.payment.token, { pay: true })
    expect(payment).toMatchObject({ state: 'unpaid', url: expect.any(String) })
    expect(await one(id)).toMatchObject({ payment: 'unpaid', booking: 'confirmed' })
    await stripe.pay(sessionIn(payment.url))
    expect(await one(id)).toMatchObject({ payment: 'paid', booking: 'confirmed' })
  })
})

describe('places', () => {
  it('are held while someone pays, and free again when the page has expired', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1, showLeft: true }) })
    online()
    const { body } = await send(id)
    expect(body).toMatchObject({ booking: 'confirmed', payment: { heldUntil: expect.any(String) } })
    expect(Date.parse(body.payment.heldUntil) - Date.now()).toBeGreaterThan(29 * 60_000)
    expect((await send(id)).body).toEqual({ ok: false, error: 'full' })
    await stripe.expire(sessionIn(body.payment.url))
    expect(await one(id)).toMatchObject({ payment: 'unpaid', booking: 'canceled' })
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [], left: { form: 1 } })
    const next = await send(id)
    expect(next.body.booking).toBe('confirmed')
    // Too late for the first one.
    expect((await ask(id, body.payment.token, { pay: true })).payment).toMatchObject({ state: 'unpaid', place: 'full' })
    await stripe.expire(sessionIn(next.body.payment.url))
    const { payment } = await ask(id, body.payment.token, { pay: true })
    await stripe.pay(sessionIn(payment.url))
    expect((await all(id)).map(({ payment, booking }) => [payment, booking])).toEqual([['paid', 'confirmed'], ['unpaid', 'canceled']])
  })

  it('come free without a webhook too, but only after asking Stripe', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 2 }) })
    const [first] = [await send(id), await send(id)]
    // One of them paid, and the event got lost.
    await stripe.pay(sessionIn(first!.body.payment.url))
    later(40)
    await runFormTasks(site.payload)
    expect((await all(id)).map(({ payment, booking }) => [payment, booking])).toEqual([['paid', 'confirmed'], ['unpaid', 'canceled']])
    expect(errors.join()).toContain('no webhook said so')
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [] })
  })

  it('stay held while Stripe can’t be asked', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    await send(id)
    later(40)
    stripe.trouble.push('fail', 'fail', 'fail')
    await runFormTasks(site.payload)
    expect(await one(id)).toMatchObject({ payment: 'unpaid', booking: 'confirmed' })
    vi.useRealTimers()
    later(110)
    await runFormTasks(site.payload)
    expect(await one(id)).toMatchObject({ payment: 'unpaid', booking: 'canceled' })
  }, 20_000)

  it('open a full form again by themselves when someone looks at it', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    await send(id)
    later(40)
    expect((await site.request('GET', `/forms/${id}/live`)).body.places).toEqual({ full: [] })
  })

  it('are never oversold while many people pay, give up and come back', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 3 }) })
    online()
    const replies = await Promise.all(Array.from({ length: 8 }, () => send(id)))
    const sent = replies.filter(({ body }) => body.ok).map(({ body }) => body.payment)
    expect(sent).toHaveLength(3)
    await Promise.all([stripe.pay(sessionIn(sent[0].url)), stripe.expire(sessionIn(sent[1].url)), stripe.expire(sessionIn(sent[2].url))])
    const back = await Promise.all([ask(id, sent[1].token, { pay: true }), ask(id, sent[2].token, { pay: true }), send(id), send(id)])
    const confirmed = (await all(id)).filter(({ booking }) => booking === 'confirmed')
    expect(confirmed.length).toBeLessThanOrEqual(3)
    expect(back.filter((reply: any) => (reply.payment ?? reply.body?.payment)?.url)).toHaveLength(2)
    expect(confirmed).toHaveLength(3)
  }, 20_000)

  it('aren’t given to a response in the trash whose money comes late, and the payment is stored', async () => {
    const own = await paidSite({ overrides: { responses: (responses) => ({ ...responses, trash: true }) } })
    const { id } = await own.createForm({ definition: course({ amount: 25 }, { max: 3 }) })
    const { payment } = (await send(id, {}, {}, own)).body
    const before = await one(id, own)
    await own.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: before.id } }, data: { booking: 'canceled', paymentHold: 'ended', deletedAt: new Date().toISOString() } } as never)
    await stripe.pay(sessionIn(payment.url))
    expect((await hook(stripe.events.at(-1)!, own)).status).toBe(200)
    const { docs } = await own.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, trash: true, showHiddenFields: true, overrideAccess: true } as never) as any
    expect(docs[0]).toMatchObject({ payment: 'paid', booking: 'canceled' })
    expect(docs[0].state ?? null).toBeNull()
  })

  it('go to who waits before someone who comes back to pay', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1, waitingList: true }) })
    online()
    const { payment } = (await send(id)).body
    expect((await send(id)).body.booking).toBe('waiting')
    await stripe.expire(sessionIn(payment.url))
    expect((await ask(id, payment.token, { pay: true })).payment).toMatchObject({ state: 'unpaid', place: 'full' })
    // The team decides who is next, and may still choose the first one.
    const [first, second] = await all(id)
    await site.request('POST', `/form-responses/${second.id}/place`, { booking: 'canceled' }, { as: site.tokens.editor })
    expect((await ask(id, payment.token, { pay: true })).payment.url).toBeTruthy()
    expect((await all(id)).find((one) => one.id === first.id)).toMatchObject({ booking: 'confirmed', paymentHold: 'held' })
  })

  it('are taken back for someone who paid at the last moment, if there still is one', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }), followUps: [email('thanks')] })
    const { body } = await send(id)
    const session = sessionIn(body.payment.url)
    // The team canceled the place without closing the page, such as while Stripe couldn't be reached.
    await site.payload.db.updateOne({ collection: 'form-responses', where: { form: { equals: id } }, data: { booking: 'canceled', paymentHold: 'ended' } } as never)
    await stripe.pay(session)
    await hook(stripe.events.at(-1)!)
    expect(await one(id)).toMatchObject({ payment: 'paid', booking: 'confirmed' })
    expect(subjects()).toEqual(['thanks'])
  })

  it('say so when someone paid and there is none left, and the emails wait for a place', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }), followUps: [email('thanks'), email('team', { to: { addresses: ['team@example.com'] }, for: 'everyone' })] })
    const { body } = await send(id)
    const session = sessionIn(body.payment.url)
    const { id: response } = await one(id)
    const { givePlacesBack } = await import('../../src/server/places.js')
    const { contextOf } = await import('../../src/server/plugin.js')
    await site.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: response } }, data: { booking: 'canceled', paymentHold: 'ended' } } as never)
    await givePlacesBack(contextOf(site.payload), site.payload, { form: id, id: response })
    online()
    await stripe.pay(sessionIn((await send(id)).body.payment.url))
    mail.mockClear()
    await stripe.pay(session)
    expect((await all(id))[0]).toMatchObject({ payment: 'paid', booking: 'canceled' })
    expect(errors.join()).toContain('it went to someone else before that')
    expect((await ask(id, body.payment.token)).payment).toMatchObject({ state: 'paid', place: 'missing' })
    expect(subjects()).toEqual(['team'])
    // The team finds one more chair.
    const { status } = await site.request('POST', `/form-responses/${response}/place`, { booking: 'confirmed', over: true }, { as: site.tokens.editor })
    expect(status).toBe(200)
    expect(subjects()).toEqual(['team', 'thanks'])
    expect((await ask(id, body.payment.token)).payment).toEqual({ state: 'paid', amount: 25, currency: 'EUR', test: true })
  })

  it('are called reserved in an email that goes out before the payment', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1, waitingList: true }), followUps: [
      email('now', { after: 'sending', for: 'everyone', subject: 'now: {{_place}}' }), email('paid', { subject: 'paid: {{_place}}' }),
    ] })
    online()
    const { url } = (await send(id)).body.payment
    expect(subjects()).toEqual(['now: Place reserved until paid'])
    await stripe.pay(sessionIn(url))
    expect(subjects()).toEqual(['now: Place reserved until paid', 'paid: Place confirmed'])
    await send(id)
    expect(subjects().at(-1)).toBe('now: On the waiting list')
  })

  it('that the team gave are called the same until they are paid, as in the inbox', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1, waitingList: true }), followUps: [email('pay', { after: 'sending', subject: 'pay: {{_place}}' })] })
    online()
    await stripe.pay(sessionIn((await send(id)).body.payment.url))
    await send(id)
    const [, waiting] = await all(id)
    await site.request('POST', `/form-responses/${waiting.id}/place`, { booking: 'confirmed', over: true }, { as: site.tokens.editor })
    expect(subjects().at(-1)).toBe('pay: Place reserved until paid')
  })

  it('from a waiting list are paid once the team has given one', async () => {
    const link = email('pay', { after: 'sending', message: 'Pay {{_amount}} here: [Pay now]({{_payment}}) or {{_payment}}' })
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1, waitingList: true }), followUps: [link, email('thanks'), email('wait', { for: 'waiting' })] })
    online()
    await stripe.pay(sessionIn((await send(id)).body.payment.url))
    mail.mockClear()
    const waiting = await send(id)
    expect(waiting.body).toEqual({ ok: true, booking: 'waiting', payment: { state: 'waiting', amount: 25, currency: 'EUR', test: true, token: expect.any(String) } })
    expect(subjects()).toEqual(['wait'])
    const [, response] = await all(id)
    expect(response.paymentCheckAt ?? null).toBeNull()
    await site.request('POST', `/form-responses/${response.id}/place`, { booking: 'confirmed', over: true }, { as: site.tokens.editor })
    expect(subjects()).toEqual(['wait', 'pay'])
    const { html, text } = mail.mock.calls.at(-1)![0]
    const [address] = /http:\/\/localhost:3000\/form\/[\da-f]+\?[^\s)]+/.exec(text)!
    expect(text).toContain('Pay €25.00 here')
    expect(html).toContain(`<a href="${address!.replaceAll('&', '&#38;')}"`)
    const token = new URL(address!).searchParams.get('pf-payment')!
    // The team gave this place, so no clock takes it away.
    later(60 * 24 * 3)
    await runFormTasks(site.payload)
    expect((await all(id))[1]).toMatchObject({ payment: 'unpaid', booking: 'confirmed' })
    const { payment } = await ask(id, token, { pay: true })
    await stripe.pay(sessionIn(payment.url))
    expect((await all(id))[1]).toMatchObject({ payment: 'paid', booking: 'confirmed' })
    expect(subjects()).toEqual(['wait', 'pay', 'thanks'])
  })

  it('that the team cancels can’t be paid anymore', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    const { body } = await send(id)
    const { id: response } = await one(id)
    const cancel = () => site.request('POST', `/form-responses/${response}/place`, { booking: 'canceled' }, { as: site.tokens.editor })
    expect((await cancel()).status).toBe(200)
    expect(stripe.session(sessionIn(body.payment.url)).status).toBe('expired')
    expect((await ask(id, body.payment.token, { pay: true })).payment).toEqual({ state: 'unpaid', amount: 25, currency: 'EUR', test: true, closed: true })
    const other = (await send(id)).body.payment
    await stripe.pay(sessionIn(other.url))
    const second = (await all(id))[1]
    const refused = await site.request('POST', `/form-responses/${second.id}/place`, { booking: 'canceled' }, { as: site.tokens.editor })
    expect([refused.status, refused.body.errors[0].message]).toEqual([409, 'They paid a moment ago. Reload the page to see it.'])
    expect((await all(id))[1]).toMatchObject({ payment: 'paid', booking: 'confirmed' })
  })

  it('count nobody who never paid when limits come later', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const [first, second] = [await send(id), await send(id)]
    await stripe.expire(sessionIn(first.body.payment.url))
    await stripe.pay(sessionIn(second.body.payment.url))
    await site.payload.update({ collection: 'forms', id, data: { definition: course({ amount: 25 }, { max: 2, showLeft: true }), _status: 'published' }, overrideAccess: true } as never)
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [], left: { form: 1 } })
    // Who comes back now has to ask for a place like everyone else.
    const { payment } = await ask(id, first.body.payment.token, { pay: true })
    expect(payment.url).toEqual(expect.any(String))
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: ['form'], left: { form: 0 } })
  })
})

describe('what a visitor can ask', () => {
  it('needs the right token of the right form', async () => {
    const [form, other] = [await site.createForm({ definition: course({ amount: 25 }) }), await site.createForm({ definition: course({ amount: 25 }) })]
    const { token } = (await send(form.id)).body.payment
    const [own, id, signature] = token.split('.')
    for (const wrong of [undefined, '', 7, `${own}.${id}.x`, `${other.id}.${id}.${signature}`, token.slice(0, -1), 'a'.repeat(5000)]) {
      expect(await ask(form.id, wrong as string), String(wrong)).toEqual({ ok: false, error: 'notFound' })
    }
    expect(await ask(other.id, token)).toEqual({ ok: false, error: 'notFound' })
    expect(await ask(form.id, `${token}.paid`)).toMatchObject({ ok: true })
    expect(JSON.stringify(await ask(form.id, token))).not.toContain('person')
    const plain = await site.request('POST', `/forms/${form.id}/payment`, undefined, { raw: JSON.stringify({ token }), headers: { 'content-type': 'text/plain' } })
    expect(plain.status).toBe(400)
  })

  it('ends with the form: no new page once it is closed, but one that is open still works', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const { payment } = (await send(id)).body
    await site.payload.update({ collection: 'forms', id, data: { acceptingResponses: false, _status: 'published' }, overrideAccess: true } as never)
    expect((await ask(id, payment.token, { pay: true })).payment.url).toBe(payment.url)
    await stripe.expire(sessionIn(payment.url))
    expect((await ask(id, payment.token, { pay: true })).payment).toMatchObject({ state: 'unpaid', closed: true })
  })

  it('also ends with the form for someone who couldn’t get to Stripe before, and their place is free again', async () => {
    for (const trouble of ['fail', 'drop', 'dropAfter'] as const) {
      const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
      stripe.trouble.push(...Array.from({ length: trouble === 'fail' ? 2 : 3 }, () => trouble))
      const { payment } = (await send(id)).body
      expect(payment.url).toBeUndefined()
      await site.payload.update({ collection: 'forms', id, data: { acceptingResponses: false, _status: 'published' }, overrideAccess: true } as never)
      const { id: response } = await one(id)
      const pages = () => stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response).length
      const before = pages()
      for (let i = 0; i < 2; i++) {
        const asked = (await ask(id, payment.token, { pay: true })).payment
        expect(asked).toMatchObject({ state: 'unpaid', closed: true })
        expect(asked.url).toBeUndefined()
      }
      expect(pages()).toBe(before)
      expect(await one(id)).toMatchObject({ booking: 'canceled' })
    }
  }, 40_000)

  it('waits with the place while Stripe refuses the key, and goes on once it works', async () => {
    const own = { secretKey: 'sk_test_paused', webhookSecret: 'whsec_sk_test_paused' }
    const other = await paidSite({ payments: payments(own) })
    const make = async (more?: object) => (await other.createForm({ definition: course({ amount: 25, ...more }, { max: 1 }) })).id
    const [first, second, shut] = [await make({ holdMinutes: 180 }), await make(), await make()]
    const pages = (response: string) => stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === response)
    // One has seen no page yet, one has an open page.
    stripe.trouble.push(...Array<'drop'>(3).fill('drop'))
    const waiting = (await send(first, {}, {}, other)).body.payment
    const open = (await send(second, {}, {}, other)).body.payment
    stripe.trouble.push(...Array<'drop'>(3).fill('drop'))
    const late = (await send(shut, {}, {}, other)).body.payment
    expect([waiting.url, late.url]).toEqual([undefined, undefined])
    const before = await one(first, other)
    stripe.refused.add(own.secretKey)
    try {
      for (let i = 0; i < 3; i++) expect(await ask(first, waiting.token, { pay: true }, other)).toEqual({ ok: false, error: 'unavailable' })
      expect(await getLiveForm(other.payload, first)).toBeNull()
      // Nothing changed for them but the number of the attempt.
      const now = await one(first, other)
      expect(now).toMatchObject({ payment: 'unpaid', booking: 'confirmed', paymentHold: 'held', paymentAttempt: { units: 2500 } })
      expect(now.paymentAttempt.over).toBeUndefined()
      expect(now.paymentAttempt.until).toBeGreaterThanOrEqual(before.paymentAttempt.until)
      expect((await ask(first, waiting.token, {}, other)).payment).toMatchObject({ state: 'unpaid', heldUntil: expect.any(String) })
      expect((await ask(second, open.token, { pay: true }, other)).error).toBe('unavailable')
      expect((await one(second, other)).booking).toBe('confirmed')
      expect(pages(before.id)).toHaveLength(0)
      // A form that someone has closed is closed, whatever else is wrong.
      await other.payload.update({ collection: 'forms', id: shut, data: { _status: 'draft' }, overrideAccess: true } as never)
      expect((await ask(shut, late.token, { pay: true }, other)).payment).toMatchObject({ state: 'unpaid', closed: true })
      expect(await one(shut, other)).toMatchObject({ booking: 'canceled' })
    } finally { stripe.refused.delete(own.secretKey) }
    later(3)
    expect((await ask(second, open.token, { pay: true }, other)).payment.url).toBe(open.url)
    const { payment } = await ask(first, waiting.token, { pay: true }, other)
    expect(payment).toMatchObject({ url: expect.any(String), heldUntil: expect.any(String) })
    expect(pages(before.id)).toHaveLength(1)
    expect((await ask(shut, late.token, { pay: true }, other)).payment.url).toBeUndefined()
  }, 40_000)

  it('gives the place away when the promised time is over, also while Stripe refuses the key', async () => {
    const own = { secretKey: 'sk_test_over', webhookSecret: 'whsec_sk_test_over' }
    const other = await paidSite({ payments: payments(own) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.trouble.push(...Array<'drop'>(3).fill('drop'))
    const { token } = (await send(id, {}, {}, other)).body.payment
    stripe.refused.add(own.secretKey)
    try {
      expect(await ask(id, token, { pay: true }, other)).toEqual({ ok: false, error: 'unavailable' })
      vi.useFakeTimers({ toFake: ['Date'], now: (await one(id, other)).paymentAttempt.until + 5 * 60_000 })
      await runFormTasks(other.payload)
      expect(await one(id, other)).toMatchObject({ payment: 'unpaid', booking: 'canceled' })
      // They can still come back for another one later.
      expect(await ask(id, token, { pay: true }, other)).toEqual({ ok: false, error: 'unavailable' })
    } finally { stripe.refused.delete(own.secretKey) }
    vi.setSystemTime(Date.now() + 2 * 60_000)
    expect((await ask(id, token, { pay: true }, other)).payment).toMatchObject({ url: expect.any(String), heldUntil: expect.any(String) })
  }, 20_000)

  it('keeps the place of someone who may not answer for a moment, such as when they are signed out', async () => {
    let allowed = true
    const own = { secretKey: 'sk_test_out', webhookSecret: 'whsec_sk_test_out' }
    const other = await paidSite({ payments: payments(own), access: { respond: () => allowed } })
    const { id } = await other.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.trouble.push(...Array<'drop'>(3).fill('drop'))
    const { token } = (await send(id, {}, {}, other)).body.payment
    allowed = false
    expect(await ask(id, token, { pay: true }, other)).toEqual({ ok: false, error: 'unavailable' })
    const now = await one(id, other)
    expect(now).toMatchObject({ payment: 'unpaid', booking: 'confirmed' })
    expect(now.paymentAttempt.over).toBeUndefined()
    expect(stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === now.id)).toHaveLength(0)
    allowed = true
    later(3)
    expect((await ask(id, token, { pay: true }, other)).payment).toMatchObject({ url: expect.any(String) })
    // A page that is already open can still be used, whatever happens to the form.
    allowed = false
    await other.payload.update({ collection: 'forms', id, data: { _status: 'draft' }, overrideAccess: true } as never)
    expect((await ask(id, token, { pay: true }, other)).payment.url).toEqual(expect.any(String))
  }, 20_000)

  it('gives no new page either when the keys come back but the form has closed', async () => {
    const keys: StripePaymentsOptions['keys'] = vi.fn(() => undefined)
    const own = { secretKey: 'sk_test_back', webhookSecret: 'whsec_sk_test_back' }
    vi.mocked(keys).mockReturnValue(own)
    const other = await paidSite({ payments: stripePayments({ account: () => 'a', keys, apiURL: stripe.url }) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    stripe.trouble.push(...Array<'drop'>(3).fill('drop'))
    const { token } = (await send(id, {}, {}, other)).body.payment
    vi.mocked(keys).mockReturnValue(undefined)
    expect((await ask(id, token, { pay: true }, other)).error).toBe('unavailable')
    expect((await one(id, other)).booking).toBe('confirmed')
    // Someone can still switch it off, but not on again.
    const update = (acceptingResponses: boolean) => other.payload.update({ collection: 'forms', id, data: { acceptingResponses, _status: 'published' }, overrideAccess: true } as never)
    await expect(update(true)).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('isn’t connected') }] } })
    await update(false)
    await expect(update(true)).rejects.toThrow()
    vi.mocked(keys).mockReturnValue(own)
    expect((await ask(id, token, { pay: true }, other)).payment).toMatchObject({ closed: true })
    expect((await one(id, other)).booking).toBe('canceled')
  }, 20_000)

  it('lets someone close a form with a date in the past while the key is refused, and not open it again', async () => {
    const keys: StripePaymentsOptions['keys'] = vi.fn(() => undefined)
    const own = { secretKey: 'sk_test_date', webhookSecret: 'whsec_sk_test_date' }
    vi.mocked(keys).mockReturnValue(own)
    const other = await paidSite({ payments: stripePayments({ account: () => 'a', keys, apiURL: stripe.url }) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    const update = (data: object) => other.payload.update({ collection: 'forms', id, data: { ...data, _status: 'published' }, overrideAccess: true } as never)
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
    stripe.refused.add(own.secretKey)
    // An answer about the key counts for a few seconds.
    later(1)
    try {
      await expect(update({ closesAt: inDays(1) })).rejects.toMatchObject({ status: 400 })
      await update({ closesAt: inDays(-1) })
      expect((await other.request('GET', `/forms/${id}/live`)).body).toEqual({ ok: false, error: 'closed' })
      for (const closesAt of [null, inDays(1)]) await expect(update({ closesAt })).rejects.toMatchObject({ status: 400 })
      expect((await other.request('GET', `/forms/${id}/live`)).body).toEqual({ ok: false, error: 'closed' })
    } finally { stripe.refused.delete(own.secretKey) }
    vi.setSystemTime(Date.now() + 60_000)
    await update({ closesAt: null })
    expect((await other.request('GET', `/forms/${id}/live`)).body.ok).not.toBe(false)
  }, 20_000)

  it('asks Stripe when someone says they paid and no event has come, and not once it knows', async () => {
    const warn = vi.spyOn(site.payload.logger, 'warn')
    const { id } = await site.createForm({ definition: course({ amount: 25, email: 'email' }), followUps: [email('thanks')] })
    const { url, token } = (await send(id)).body.payment
    expect((await ask(id, token, { check: true })).payment).toMatchObject({ state: 'unpaid' })
    expect(warn).not.toHaveBeenCalled()
    await stripe.pay(sessionIn(url))
    expect((await ask(id, token)).payment).toMatchObject({ state: 'unpaid' })
    const answers = await Promise.all([1, 2, 3].map(() => ask(id, token, { check: true })))
    expect(answers.map(({ payment }) => payment.state)).toEqual(['paid', 'paid', 'paid'])
    expect(warn.mock.calls.flat().map((given) => (given as { msg: string }).msg).join()).toContain('no webhook said so in time')
    await vi.waitFor(() => expect(subjects()).toEqual(['thanks']))
    const before = stripe.requests.length
    expect((await ask(id, token, { check: true })).payment).toMatchObject({ state: 'paid' })
    expect(stripe.requests).toHaveLength(before)
    // A page that has closed: they can pay on a new one.
    const other = (await send(id)).body.payment
    await stripe.expire(sessionIn(other.url))
    expect((await ask(id, other.token, { check: true })).payment).toMatchObject({ state: 'unpaid' })
    expect((await ask(id, other.token, { pay: true })).payment.url).not.toBe(other.url)
    warn.mockRestore()
  }, 20_000)

  it('only leads back to this site, without what the link answered', async () => {
    const definition = course({ amount: 25 })
    definition.pages[0]!.questions[1]!.link = 'people'
    const { id } = await site.createForm({ definition })
    for (const page of ['https://evil.example/x', 'javascript:alert(1)', 'nonsense', 'http://localhost:3000@evil.example/']) expect((await send(id, {}, { page })).body, page).toEqual({ ok: false, error: 'unavailable' })
    expect(await all(id)).toEqual([])
    expect(errors.join()).toContain('isn’t known as part of this site')
    const { body } = await send(id, {}, { page: 'http://localhost:3000/a?people=4&PEOPLE=5&x=1&pf-payment=old#part' })
    const back = new URL(String(stripe.session(sessionIn(body.payment.url)).params.cancel_url))
    expect([back.pathname, [...back.searchParams.keys()], back.hash]).toEqual(['/a', ['x', 'pf-payment'], ''])
  })

  it('may come back to other places the site names', async () => {
    const other = await paidSite({ payments: payments({ origins: ({ form }) => [`https://form-${form.id}.example`] }) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    expect((await send(id, {}, { page: `https://form-${id}.example/x` }, other)).body.payment.url).toEqual(expect.any(String))
    expect((await send(id, {}, { page: 'https://form-99.example/x' }, other)).body).toEqual({ ok: false, error: 'unavailable' })
  })

  it('believes no address that comes with a request', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }), followUps: [email('pay', { after: 'sending', message: '[Pay]({{_payment}})' })] })
    const forged = await site.request('POST', `/forms/${id}/submit`, { version: 1, key: key(), answers: answers(), page: 'https://evil.example/pay' }, { headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', origin: 'https://evil.example' } })
    expect(forged.body).toEqual({ ok: false, error: 'unavailable' })
    expect(await all(id)).toEqual([])
    // Another page of this site is fine to come back to. An email still leads to the form.
    expect((await send(id, {}, { page: 'http://localhost:3000/go?to=evil.example' })).body.ok).toBe(true)
    expect(mail.mock.lastCall![0].text).toContain(`http://localhost:3000/form/${id}?pf-payment=`)
    expect(mail.mock.lastCall![0].text).not.toContain('evil')
    const [{ id: response }] = await all(id)
    expect((await site.request('POST', `/form-responses/${response}/payment`, { link: true }, { as: site.tokens.editor })).body.link).toContain(`http://localhost:3000/form/${id}?`)
  })

  it('takes no payments on a live site that doesn’t say where it is', async () => {
    const lost = await paidSite({ formURL: '/form/:id' })
    const message = 'This site doesn’t say what its own address is, so nobody could come back after paying. Ask your developer to set `serverURL`, or `origins` of `stripePayments`.'
    const definition = course({ amount: 25 })
    const { id } = await lost.createForm({ definition })
    const told = await paidSite({ payments: payments({ origins: ['https://www.example.com'] }) })
    vi.stubEnv('NODE_ENV', 'production')
    try {
      expect((await send(id, {}, {}, lost)).body.ok).toBe(false)
      expect(await all(id, lost)).toEqual([])
      expect(errors.join()).toContain(message)
      expect((await lost.request('GET', `/forms/${id}/payments`, undefined, { as: lost.tokens.editor })).body).toEqual({ ready: false, message })
      await expect(lost.createForm({ definition })).rejects.toMatchObject({ data: { errors: [{ message }] } })
      const form = await told.createForm({ definition })
      expect((await send(form.id, {}, { page: 'https://www.example.com/a' }, told)).body.ok).toBe(true)
      expect((await send(form.id, {}, {}, told)).body.ok).toBe(false)
    } finally { vi.unstubAllEnvs() }
    // Only the site can say where a link in an email goes.
    await expect(lost.createForm({ definition, followUps: [email('pay', { message: '{{_payment}}' })] })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('doesn’t say where its forms are') }] } })
    const response = (await send(id, {}, {}, lost)).body.ok && await one(id, lost)
    expect(await lost.request('POST', `/form-responses/${response.id}/payment`, { link: true }, { as: lost.tokens.editor })).toMatchObject({ status: 409 })
  }, 30_000)

  it('has limits', async () => {
    const strict = await paidSite({ submissions: { rateLimit: { max: 2, visitor: () => 'someone' } } })
    const { id } = await strict.createForm({ definition: course({ amount: 25 }) })
    const { token } = (await send(id, {}, {}, strict)).body.payment
    expect([(await ask(id, token, { pay: true }, strict)).ok, (await ask(id, token, { pay: true }, strict)).ok, (await ask(id, token, { pay: true }, strict)).error]).toEqual([true, true, 'tooManyRequests'])
    expect((await ask(id, token, {}, strict)).ok).toBe(true)
  })
})

describe('publishing', () => {
  const publish = (on: Site) => on.createForm({ definition: course({ amount: 25 }) })
  it('is refused with the reason until payments are set up', async () => {
    const [none, missing, live, half] = await Promise.all([paidSite({ payments: undefined }), paidSite({ payments: stripePayments({}) }), paidSite({ payments: payments({ secretKey: 'sk_live_x', apiURL: undefined }) }), paidSite({ payments: payments({ webhookSecret: '' }) })])
    await expect(publish(none)).rejects.toMatchObject({ data: { errors: [{ message: 'This site can’t take payments yet. Ask your developer to set them up, or remove the payment under Settings.' }] } })
    for (const one of [missing, half]) await expect(publish(one)).rejects.toMatchObject({ data: { errors: [{ message: 'Stripe isn’t connected for this form yet. Ask your developer to add its keys, or remove the payment under Settings.' }] } })
    await expect(publish(live)).rejects.toMatchObject({ data: { errors: [{ message: 'This site has a key for real payments, but only test payments are switched on. Ask your developer.' }] } })
    // Drafts can be saved, and forms without a payment published.
    await none.payload.create({ collection: 'forms', draft: true, data: { title: 'Draft', definition: course({ amount: 25 }), _status: 'draft' }, overrideAccess: true } as never)
    await live.createForm({ definition: course(undefined) })
    // Sites without payments keep their tables as they were.
    expect(none.config.collections.find(({ slug }) => slug === 'form-responses')!.flattenedFields.some(({ name }) => name.startsWith('payment'))).toBe(false)
  }, 30_000)

  const refusal = 'Stripe doesn’t accept this site’s key, so nobody could pay. Ask your developer to check the key and its permissions.'
  it('is refused with a key that Stripe doesn’t take, and a form that has one closes', async () => {
    const own = { secretKey: 'sk_test_gone', webhookSecret: 'whsec_sk_test_gone' }
    const other = await paidSite({ payments: payments(own) })
    const { id } = await publish(other)
    const about = async () => (await other.request('GET', `/forms/${id}/payments`, undefined, { as: other.tokens.editor })).body
    const { payment } = (await send(id, {}, {}, other)).body
    expect(payment.url).toEqual(expect.any(String))
    // Someone deletes the key in Stripe. The first one to try finds out.
    stripe.refused.add(own.secretKey)
    try {
      expect((await send(id, {}, {}, other)).body.payment.url).toBeUndefined()
      expect((await send(id, {}, {}, other)).body).toEqual({ ok: false, error: 'closed' })
      expect((await getLiveForm(other.payload, id))).toBeNull()
      expect(errors.join()).toContain('Stripe refuses the key of the payment account “default”')
      expect(errors.join()).not.toContain('sk_test')
      later(1)
      expect(await about()).toEqual({ ready: false, message: refusal })
      await expect(publish(other)).rejects.toMatchObject({ data: { errors: [{ message: refusal }] } })
    } finally { stripe.refused.delete(own.secretKey) }
    // It opens again by itself.
    later(3)
    expect((await send(id, {}, {}, other)).body.payment.url).toEqual(expect.any(String))
  })

  it('is refused with a key that may not make payment pages', async () => {
    const own = { secretKey: 'rk_test_reads', webhookSecret: 'whsec_rk_test_reads' }
    stripe.accountOf(own.secretKey).denied.add('checkout')
    await expect(publish(await paidSite({ payments: payments(own) }))).rejects.toMatchObject({ data: { errors: [{ message: refusal }] } })
    expect(errors.join()).toContain('because it lacks these permissions: Checkout Sessions (Write).')
  })

  it('goes on while Stripe can’t be reached', async () => {
    const other = await paidSite({ payments: payments({ secretKey: 'sk_test_outage', webhookSecret: 'whsec_sk_test_outage' }) })
    stripe.trouble.push(...Array<'drop'>(8).fill('drop'))
    const { id } = await publish(other)
    stripe.trouble.length = 0
    expect((await send(id, {}, {}, other)).body).toMatchObject({ ok: true, payment: { url: expect.any(String) } })
    // Not for a server that has just started, either.
    const fresh = await paidSite({ payments: payments({ secretKey: 'sk_test_later', webhookSecret: 'whsec_sk_test_later' }) })
    const form = await publish(fresh)
    later(1)
    stripe.trouble.push(...Array<'fail'>(8).fill('fail'))
    expect((await fresh.request('GET', `/forms/${form.id}/payments`, undefined, { as: fresh.tokens.editor })).body).toEqual({ ready: true, test: true })
    expect((await getLiveForm(fresh.payload, form.id))!.payment).toEqual({ test: true })
  }, 20_000)

  it('works with the key of a sandbox from Stripe’s command line, but never takes one for a real payment', async () => {
    const secretKey = 'rkcs_test_cli'
    const sandbox = await paidSite({ payments: payments({ secretKey, webhookSecret: `whsec_${secretKey}`, live: true }) })
    expect((await sandbox.request('GET', `/forms/${(await publish(sandbox)).id}/payments`, undefined, { as: sandbox.tokens.editor })).body).toEqual({ ready: true, test: true })
    await expect(publish(await paidSite({ payments: payments({ secretKey: 'rkcs_live_cli', live: true, apiURL: undefined }) }))).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('isn’t connected') }] } })
  }, 60_000)

  it('never shows or stores a key', async () => {
    const wrong = await paidSite({ payments: payments({ secretKey: 'sk_test_soon' }) })
    const { id } = await publish(wrong)
    const { body } = await send(id, {}, {}, wrong)
    stripe.refused.add('sk_test_soon')
    expect((await send(id, {}, {}, wrong)).body.payment.url).toBeUndefined()
    const seen = JSON.stringify([body, errors, await all(id, wrong), (await wrong.request('GET', `/forms/${id}`, undefined, { as: wrong.tokens.editor })).body, (await wrong.request('GET', `/forms/${id}/payments`, undefined, { as: wrong.tokens.editor })).body, wrong.config.collections.map(({ admin }) => admin.custom)])
    expect(seen).not.toContain('sk_test')
    expect(seen).not.toContain('whsec')
    expect(errors.join()).toContain('Stripe answered with StripeAuthenticationError')
  })

  it('tells the builder and the visitor whether it’s a test', async () => {
    const { id } = await publish(site)
    expect((await site.request('GET', `/forms/${id}/payments`, undefined, { as: site.tokens.editor })).body).toEqual({ ready: true, test: true })
    expect((await site.request('GET', `/forms/${id}/payments`, undefined, { as: site.tokens.customer })).status).toBe(404)
    expect((await getLiveForm(site.payload, id))!.payment).toEqual({ test: true })
  })

  it('closes a form whose keys are gone, instead of collecting what nobody can pay', async () => {
    const keys: StripePaymentsOptions['keys'] = vi.fn(() => ({ secretKey: KEY, webhookSecret: `whsec_${KEY}` }))
    const other = await paidSite({ payments: stripePayments({ account: () => 'a', keys, apiURL: stripe.url }) })
    const { id } = await publish(other)
    expect((await send(id, {}, {}, other)).body.payment.url).toEqual(expect.any(String))
    vi.mocked(keys).mockReturnValue(undefined)
    expect((await send(id, {}, {}, other)).body).toEqual({ ok: false, error: 'closed' })
    expect(errors.join()).toContain('is closed, because it asks for a payment')
  })
})

describe('the team', () => {
  it('can’t delete a response while money may still come', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const [open, processing] = [(await send(id)).body.payment, (await send(id)).body.payment]
    await stripe.pay(sessionIn(processing.url), { later: true })
    const [first, second] = await all(id)
    const remove = ({ id }: { id: string }) => site.request('DELETE', `/form-responses/${id}`, undefined, editor())
    expect((await remove(second)).body.errors[0].message).toContain('is on its way')
    // On a MongoDB replica set, the webhook about the closed page gets in the way. The server starts again by itself.
    expect((await remove(first)).status).toBe(200)
    expect(stripe.session(sessionIn(open.url)).status).toBe('expired')
    stripe.listen(undefined)
    const paid = (await send(id)).body.payment
    await stripe.pay(sessionIn(paid.url))
    const [, third] = await all(id)
    expect((await remove(third)).body.errors[0].message).toContain('paid a moment ago')
    await hook(stripe.events.at(-1)!)
    expect((await remove(third)).status).toBe(200)
  })

  it('can’t delete what someone could still pay for while the keys are missing', async () => {
    let keys = true
    const other = await paidSite({ payments: stripePayments({ apiURL: stripe.url, account: () => 'a', keys: () => (keys ? { secretKey: 'sk_test_gone', webhookSecret: 'whsec_sk_test_gone' } : undefined) }) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    const remove = async () => other.request('DELETE', `/form-responses/${(await one(id, other)).id}`, undefined, editor(other))
    const { url } = (await send(id, {}, {}, other)).body.payment
    keys = false
    const { status, body } = await remove()
    expect([status, body.errors[0].message]).toEqual([409, expect.stringContaining('Ask your developer to check the Stripe keys, then delete it again.')])
    expect(errors.join()).toMatch(/no working key for the payment account “a”/)
    // The page of a test closes by itself.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3_600_000 })
    await other.payload.delete({ collection: 'form-responses', id: (await one(id, other)).id, overrideAccess: true } as never)
    vi.useRealTimers()
    // With the keys back, it works right away, and closes the page.
    keys = true
    const second = (await send(id, {}, {}, other)).body.payment
    expect((await remove()).status).toBe(200)
    expect(stripe.session(sessionIn(second.url)).status).toBe('expired')
    expect(stripe.session(sessionIn(url)).status).toBe('open')
  })

  it('waits a month for the keys when the money is real', async () => {
    let keys = true
    const other = await paidSite({ payments: stripePayments({ apiURL: stripe.url, account: () => 'a', keys: () => (keys ? { secretKey: 'sk_test_real', webhookSecret: 'whsec_sk_test_real' } : undefined) }) })
    const { id } = await other.createForm({ definition: course({ amount: 25 }) })
    await send(id, {}, {}, other)
    const doc = await one(id, other)
    await other.payload.db.updateOne({ collection: 'form-responses', id: doc.id, data: { paymentTest: false } } as never)
    keys = false
    const remove = () => other.payload.delete({ collection: 'form-responses', id: doc.id, overrideAccess: true } as never).then(() => 'gone', (error: { status: number }) => error.status)
    for (const [days, status] of [[0, 409], [20, 409], [32, 'gone']] as const) {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * 86_400_000 })
      expect(await remove(), `after ${days} days`).toBe(status)
      vi.useRealTimers()
    }
  })

  /** As if the response had been deleted some other way, for example by putting back an older copy of the database. */
  const vanish = async (doc: { id: string }) => { await site.payload.db.deleteOne({ collection: 'form-responses', where: { id: { equals: doc.id } } } as never) }

  it('sees money that came in for a response that is gone', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }, { max: 3 }), followUps: [email('thanks')] })
    const { url } = (await send(id)).body.payment
    const doc = await one(id)
    await vanish(doc)
    await stripe.pay(sessionIn(url))
    const event = stripe.events.at(-1)!
    expect((await Promise.all([hook(event), hook(event)])).map(({ status }) => status)).toEqual([200, 200])
    expect(errors.join()).toMatch(new RegExp(`€25\\.00 was paid for response ${doc.id} to form ${id}, which has been deleted\\. Refund .*https://dashboard\\.stripe\\.com/test/payments/pi_`))
    const kept = await one(id)
    expect(kept).toMatchObject({ id: doc.id, answers: {}, status: 'new', booking: 'canceled', payment: 'paid', paymentAmount: 25, paymentCurrency: 'EUR', paymentTest: true, paymentProblem: { kind: 'deleted' }, paymentReference: stripe.session(sessionIn(url)).payment_intent, paymentLink: expect.stringContaining('/test/payments/pi_') })
    expect(subjects()).toEqual([])
    // What happens in Stripe afterwards shows here too, and then it can go for good.
    online()
    await stripe.refund(sessionIn(url))
    expect((await one(id)).payment).toBe('refunded')
    expect((await site.request('DELETE', `/form-responses/${doc.id}`, undefined, editor())).status).toBe(200)
    await hook(event)
    expect(await all(id)).toEqual([])
  })

  it('doesn’t get back what they deleted themselves, or what another site or form lost', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const { url } = (await send(id)).body.payment
    await stripe.pay(sessionIn(url))
    const paid = stripe.events.at(-1)!
    expect((await site.request('DELETE', `/form-responses/${(await one(id)).id}`, undefined, editor())).status).toBe(200)
    expect((await hook(paid)).status).toBe(200)
    expect(await all(id)).toEqual([])
    // Also long after, while Stripe can still send it again.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 86_400_000 })
    await runFormTasks(site.payload)
    vi.useRealTimers()
    expect((await hook(paid)).status).toBe(200)
    expect(await all(id)).toEqual([])
    // A copy of the site has the same form and hears of the same events.
    const next = (await send(id)).body.payment
    await vanish(await one(id))
    stripe.listen(undefined)
    await stripe.pay(sessionIn(next.url))
    const session = stripe.session(sessionIn(next.url))
    const real = session.metadata
    session.metadata = { ...real, payload_forms_site: 'another' }
    expect((await hook(stripe.eventFor(stripe.accountOf(KEY), 'checkout.session.completed', session))).status).toBe(200)
    expect(await all(id)).toEqual([])
    // Without the form there is nowhere to show it, so the log has to do.
    errors.length = 0
    session.metadata = { ...real, payload_forms_form: '999999' }
    expect((await hook(stripe.eventFor(stripe.accountOf(KEY), 'checkout.session.completed', session))).status).toBe(200)
    expect(errors.join()).toMatch(/to form 999999, which has been deleted\. Refund/)
  })

  it('sees that someone paid twice, until one of the two is refunded', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const { url, token } = (await send(id)).body.payment
    const first = sessionIn(url)
    const doc = await one(id)
    // Someone put back an older copy of the response, and it got another page.
    await site.payload.db.updateOne({ collection: 'form-responses', id: doc.id, data: { paymentAttempt: { ...doc.paymentAttempt, number: 1, session: undefined, over: true } } } as never)
    const second = sessionIn((await ask(id, token, { pay: true })).payment.url)
    expect(second).not.toBe(first)
    await stripe.pay(second)
    await stripe.pay(first)
    const intent = (session: string) => stripe.session(session).payment_intent
    expect(await one(id)).toMatchObject({ payment: 'paid', paymentReference: intent(second), paymentProblem: { kind: 'twice', reference: intent(first), link: expect.stringContaining(intent(first)!), amount: 25, currency: 'EUR' } })
    expect(errors.join()).toMatch(/was paid twice\. Refund one of the two payments in Stripe/)
    // A refund of the other one fails, and so does one of the one that is shown.
    await stripe.refundFails(await stripe.refund(first))
    await stripe.refundFails(await stripe.refund(second, 500))
    expect(await one(id)).toMatchObject({ payment: 'paid', paymentReference: intent(second), paymentProblem: { kind: 'twice', reference: intent(first), refund: { amount: 5 }, secondRefund: { amount: 25 } } })
    expect(errors.filter((message) => /a refund for response .+ €(25|5)\.00 hasn’t/.test(message))).toHaveLength(2)
    const twice = () => errors.filter((message) => /was paid twice/.test(message)).length
    expect(twice()).toBe(1)
    // They refund the one that is shown, so from now on the other one counts.
    await stripe.refund(second)
    const now = await one(id)
    expect(now).toMatchObject({ payment: 'paid', paymentReference: intent(first), paymentProblem: { refund: { amount: 25 } } })
    expect(now.paymentProblem).not.toHaveProperty('kind')
    expect(errors.filter((message) => /a refund for response/.test(message))).toHaveLength(2)
    await stripe.refund(first)
    expect((await one(id)).payment).toBe('refunded')
  })

  it('stops a payment by putting the response in the trash', async () => {
    const other = await paidSite({ overrides: { responses: (responses) => ({ ...responses, trash: true }) } })
    const { id } = await other.createForm({ definition: course({ amount: 25 }, { max: 1 }) })
    const { url, token } = (await send(id, {}, {}, other)).body.payment
    expect((await send(id, {}, {}, other)).body).toMatchObject({ ok: false })
    const trash = async (deletedAt: string | null) => other.request('PATCH', `/form-responses/${(await one(id, other)).id}?trash=true`, { deletedAt }, editor(other))
    const stored = async () => (await other.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, trash: true, showHiddenFields: true, overrideAccess: true } as never)).docs[0] as any
    expect((await trash(new Date().toISOString())).status).toBe(200)
    expect((await ask(id, token, { pay: true }, other)).payment).toMatchObject({ state: 'unpaid', closed: true })
    await runFormTasks(other.payload)
    expect(stripe.session(sessionIn(url)).status).toBe('expired')
    expect(await stored()).toMatchObject({ payment: 'unpaid', booking: 'canceled' })
    // Out of the trash again, they can pay for it.
    expect((await other.request('PATCH', `/form-responses/${(await stored()).id}?trash=true`, { deletedAt: null }, editor(other))).status).toBe(200)
    const again = (await ask(id, token, { pay: true }, other)).payment
    expect(again).toMatchObject({ state: 'unpaid', url: expect.any(String), heldUntil: expect.any(String) })
    expect(again.url).not.toBe(url)
    expect(errors).toEqual([])
  })

  it('can ask Stripe again and pass on where to pay', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    const { payment } = (await send(id)).body
    const { id: response } = await one(id)
    const path = `/form-responses/${response}/payment`
    const { link } = (await site.request('POST', path, { link: true }, editor())).body
    expect(new URL(link).searchParams.get('pf-payment')).toBe(payment.token)
    await stripe.pay(sessionIn(payment.url))
    expect((await site.request('POST', path, {}, { as: site.tokens.customer })).status).toBe(404)
    expect((await site.request('POST', path, {})).status).toBe(404)
    expect((await site.request('POST', path, {}, editor())).body).toEqual({ ok: true })
    expect((await one(id)).payment).toBe('paid')
  })

  it('can’t change a payment by hand, and doesn’t see the bookkeeping', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    await send(id)
    const { id: response } = await one(id)
    await site.request('PATCH', `/form-responses/${response}`, { payment: 'paid', paymentAmount: 1, status: 'done' }, editor())
    expect(await one(id)).toMatchObject({ payment: 'unpaid', paymentAmount: 25, status: 'done' })
    const { body } = await site.request('GET', `/form-responses/${response}`, undefined, editor())
    expect(Object.keys(body).filter((name) => /^pay|^paid/.test(name)).sort()).toEqual(['paidAt', 'payment', 'paymentAmount', 'paymentCurrency', 'paymentLink', 'paymentProblem', 'paymentReference', 'paymentRefunded', 'paymentTest'].filter((name) => name in body).sort())
    expect(body).not.toHaveProperty('paymentAttempt')
    expect(body).not.toHaveProperty('paymentAccount')
  })

  it('gets the payments in the CSV file, and can filter', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    await send(id)
    const { payment } = (await send(id)).body
    await stripe.pay(sessionIn(payment.url))
    await stripe.refund(sessionIn(payment.url), 500)
    const { body } = await site.text(`/forms/${id}/export`, site.tokens.editor)
    const [head, first, second] = body.split('\r\n')
    expect(head).toContain('Status,Payment,Amount,Refunded amount,Currency,Paid at,Payment reference')
    expect(first).toContain('Not paid (test),25,,EUR,,,')
    expect(second).toMatch(/Partly refunded \(test\),25,5,EUR,[^,]+,pi_/)
    expect((await site.text(`/forms/${id}/export?payment=unpaid`, site.tokens.editor)).body.trim().split('\r\n')).toHaveLength(2)
    expect((await site.text(`/forms/${id}/export?payment=noPlace`, site.tokens.editor)).body.trim().split('\r\n')).toHaveLength(1)
  })

  it('finds what someone has to look into, in the inbox and in the CSV file', async () => {
    const { id } = await site.createForm({ definition: course({ amount: 25 }) })
    online()
    const paid = async () => {
      const session = sessionIn((await send(id)).body.payment.url)
      await stripe.pay(session)
      return { session, response: (await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, sort: '-createdAt', limit: 1, overrideAccess: true })).docs[0]!.id }
    }
    await send(id)
    await paid()
    const failed = await paid()
    const disputed = await paid()
    const refunded = await paid()
    await stripe.refundFails(await stripe.refund(failed.session))
    await stripe.dispute(disputed.session)
    await stripe.refund(refunded.session)
    const listed = async (as: ReturnType<typeof editor> | undefined = editor()) => site.request('GET', `/form-responses/attention?limit=20&page=1&sort=-createdAt&where[and][0][form][equals]=${id}`, undefined, as)
    const expectOnly = async (...found: { response: unknown }[]) => {
      const { body } = await listed()
      expect(body).toMatchObject({ totalDocs: found.length, page: 1 })
      expect(body.docs.map((doc: { id: unknown }) => String(doc.id)).sort()).toEqual(found.map(({ response }) => String(response)).sort())
      expect((await site.text(`/forms/${id}/export?payment=attention`, site.tokens.editor)).body.trim().split('\r\n')).toHaveLength(found.length + 1)
    }
    await expectOnly(failed, disputed)
    // They give part of it back again, and this time it gets through. What failed before is only history now.
    const partly = await paid()
    await stripe.refundFails(await stripe.refund(partly.session, 1000))
    await expectOnly(failed, disputed, partly)
    await stripe.refund(partly.session, 1000)
    const doc = await site.payload.findByID({ collection: 'form-responses', id: partly.response, overrideAccess: true, showHiddenFields: true }) as any
    expect(doc).toMatchObject({ payment: 'partlyRefunded', paymentProblem: { refund: { past: true } } })
    await expectOnly(failed, disputed)
    // Someone who paid, but has no place.
    const lost = await paid()
    await site.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: lost.response } }, data: { booking: 'canceled' } } as never)
    // And someone who paid twice.
    const twice = await paid()
    await site.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: twice.response } }, data: { paymentProblem: { kind: 'twice', session: 'cs_test_other' } } } as never)
    await expectOnly(failed, disputed, lost, twice)
    expect((await listed({ as: undefined } as never)).status).toBe(404)
  })

  it.skipIf(!canHaveTransactions)('gets the payment in its actions', async () => {
    const run = vi.fn(async (_: any) => undefined)
    const saved = vi.fn(async (_: any) => undefined)
    const other = await paidSite({ followUps: { actions: [{ name: 'own', label: 'Own', run }] }, submissions: { rateLimit: false, save: saved } }, { transactions: true })
    const { id } = await other.createForm({ definition: course({ amount: 25 }), followUps: [{ id: 'f', type: 'action', action: 'own' }] })
    online(other)
    const { payment } = (await send(id, {}, {}, other)).body
    expect(saved.mock.calls[0]![0].response.payment).toEqual({ amount: 25, currency: 'EUR' })
    expect(run).not.toHaveBeenCalled()
    await stripe.pay(sessionIn(payment.url))
    expect(run.mock.calls[0]![0].response.payment).toEqual({ state: 'paid', amount: 25, currency: 'EUR', test: true, reference: expect.stringContaining('pi_'), paidAt: expect.any(String) })
  })

  it('keeps encrypted answers encrypted', async () => {
    const other = await paidSite({ responses: { encrypt: true } })
    const { id } = await other.createForm({ definition: course({ amount: 25, email: 'email' }) })
    const { payment } = (await send(id, {}, {}, other)).body
    expect(stripe.session(sessionIn(payment.url)).params.customer_email).toContain('person')
    const raw = await other.payload.db.findOne({ collection: 'form-responses', where: { form: { equals: id } } } as never)
    expect(JSON.stringify(raw)).not.toContain('person')
  })
})

describe('several businesses on one site', () => {
  const secrets: Record<string, string> = { a: 'sk_test_a', b: 'sk_test_b' }
  let shared: Site
  beforeAll(async () => {
    shared = await paidSite({
      overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, { name: 'tenant', type: 'text' }] }) },
      payments: stripePayments({ apiURL: stripe.url, account: ({ form }) => form.doc.tenant as string, keys: (account) => (secrets[account] ? { secretKey: secrets[account], webhookSecret: `whsec_${secrets[account]}` } : undefined) }),
    })
  })
  const make = (tenant?: string) => shared.createForm({ definition: course({ amount: 25 }), ...(tenant && { tenant }) })

  it('uses the keys of the one a form belongs to, also when it is published', async () => {
    const [a, b] = [await make('a'), await make('b')]
    await expect(make('c')).rejects.toThrow()
    await expect(make()).rejects.toThrow()
    const [first, second] = [(await send(a.id, {}, {}, shared)).body.payment, (await send(b.id, {}, {}, shared)).body.payment]
    expect(stripe.accountOf('sk_test_a').sessions.has(sessionIn(first.url))).toBe(true)
    expect(stripe.accountOf('sk_test_b').sessions.has(sessionIn(second.url))).toBe(true)
  })

  it('lets nobody say something about another’s payment', async () => {
    const [a, b] = [await make('a'), await make('b')]
    const mine = (await send(a.id, {}, {}, shared)).body.payment
    const theirs = (await send(b.id, {}, {}, shared)).body.payment
    await stripe.pay(sessionIn(mine.url))
    const event = stripe.events.at(-1)!
    expect((await hook(event, shared, '/forms/payments/webhook/b')).status).toBe(400)
    expect((await hook(event, shared)).status).toBe(400)
    expect((await hook(event, shared, '/forms/payments/webhook/nobody')).status).toBe(400)
    // B signs an event about a response of A, with everything right but whose it is.
    const response = await one(a.id, shared)
    const forged = stripe.eventFor(stripe.accountOf('sk_test_b'), 'checkout.session.completed', { ...stripe.session(sessionIn(theirs.url)), metadata: { payload_forms_response: response.id } })
    const asked = stripe.requests.length
    expect((await hook(forged, shared, '/forms/payments/webhook/b')).status).toBe(200)
    expect(stripe.requests).toHaveLength(asked)
    expect((await one(a.id, shared)).payment).toBe('unpaid')
    expect((await hook(event, shared, '/forms/payments/webhook/a')).status).toBe(200)
    expect((await one(a.id, shared)).payment).toBe('paid')
    expect(await ask(b.id, mine.token, {}, shared)).toEqual({ ok: false, error: 'notFound' })
  })

  it('asks for keys only by a name that can be one, and says nothing about which there are', async () => {
    const asked: string[] = []
    const known = ['7', '65f0c1d2e3a4b5c6d7e8f901', '0b0f4c1e-8f0a-4f6e-9d53-2a6f0c1d2e3a']
    const careful = await paidSite({ payments: stripePayments({ apiURL: stripe.url, account: () => '7', keys: (account) => {
      asked.push(account)
      if (account === 'broken') throw new Error('No such tenant')
      return known.includes(account) ? { secretKey: KEY, webhookSecret: `whsec_${KEY}` } : undefined
    } }) })
    const event = stripe.eventFor(stripe.accountOf(KEY), 'checkout.session.completed', { id: 'cs', object: 'checkout.session', metadata: {} })
    for (const name of known) expect((await hook(event, careful, `/forms/payments/webhook/${name}`)).status, name).toBe(200)
    asked.length = 0
    const replies = []
    for (const name of ['nobody', 'broken', '..%2F..%2Fetc', 'a.b', 'a%00', '%24ne', 'a%20b', 'x'.repeat(65)]) replies.push(await hook(event, careful, `/forms/payments/webhook/${name}`))
    // One that is there, with a wrong signature.
    replies.push(await hook({ ...event, signature: 't=1,v1=00' }, careful, '/forms/payments/webhook/7'))
    expect(new Set(replies.map(({ status, body }) => JSON.stringify([status, body])))).toEqual(new Set(['[400,{"ok":false}]']))
    expect(asked).toEqual(['nobody', 'broken', '7'])
  })

  it('keeps a payment with the account it began with when the form moves', async () => {
    const { id } = await make('a')
    const { url } = (await send(id, {}, {}, shared)).body.payment
    await shared.payload.update({ collection: 'forms', id, data: { tenant: 'b', _status: 'published' }, overrideAccess: true } as never)
    await stripe.pay(sessionIn(url))
    expect((await hook(stripe.events.at(-1)!, shared, '/forms/payments/webhook/a')).status).toBe(200)
    expect((await one(id, shared)).payment).toBe('paid')
  })
})

describe('the options', () => {
  it('say what is wrong with them', () => {
    expect(() => stripePayments({ account: () => 'a' })).toThrow('need each other')
    expect(() => stripePayments({ account: () => 'a', keys: () => undefined, secretKey: KEY })).toThrow('takes no `secretKey`')
    expect(() => stripePayments({ origins: ['www.example.com'] })).toThrow('must be an address')
  })
  it('never use a stand-in with a live key', async () => {
    const provider = payments({ secretKey: 'rk_live_x', live: true })
    expect(await provider.open('default', site.payload)).toBe('live')
    const real = stripePayments({ secretKey: 'rk_live_x', webhookSecret: 'whsec_x', live: true })
    expect(await real.open('default', site.payload)).toMatchObject({ test: false })
  })
})

it('works in transactions too', async () => {
  const other = await paidSite({}, { transactions: true })
  const { id } = await other.createForm({ definition: course({ amount: 25 }, { max: 2 }), followUps: [email('thanks')] })
  online(other)
  const replies = await Promise.all([1, 2, 3, 4].map(() => send(id, {}, {}, other)))
  const sent = replies.filter(({ body }) => body.ok).map(({ body }) => body.payment)
  expect(sent).toHaveLength(2)
  await stripe.pay(sessionIn(sent[0].url))
  await stripe.expire(sessionIn(sent[1].url))
  expect((await all(id, other)).map(({ payment, booking }) => `${payment} ${booking}`).sort()).toEqual(['paid confirmed', 'unpaid canceled'])
  expect(subjects()).toEqual(['thanks'])
}, 20_000)
