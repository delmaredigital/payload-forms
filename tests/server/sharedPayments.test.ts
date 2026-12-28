import type { CollectionConfig } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getLiveForm, type ChoiceSource, type FollowUp, type FormDefinition } from '../../src/index.js'
import { stripePayments } from '../../src/stripe/index.js'
import { createSite, type Site } from './fixture.js'
import { fakeStripe, type FakeStripe } from './fakeStripe.js'

/* People who pay for a course that several forms offer, and what the team sees of it. */

const KEY = 'sk_test_main'
const courses: CollectionConfig = {
  slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true, update: ({ req }) => req.user?.collection === 'users' && mayEdit },
  fields: [{ name: 'title', type: 'text' }, { name: 'open', type: 'checkbox', defaultValue: true }, { name: 'places', type: 'number' }],
}
const source: ChoiceSource = { name: 'courses', collection: 'courses', where: () => { if (away) throw new Error('away'); return { open: { equals: true } } }, sort: 'title', places: (course) => course.places ?? null }
let mayEdit = true
let away = false
let stripe: FakeStripe
let site: Site
const mail = vi.fn(async (_: any) => undefined)
const errors: string[] = []

beforeAll(async () => {
  stripe = await fakeStripe()
  site = await createSite({ submissions: { rateLimit: false }, choiceSources: [source], payments: stripePayments({ secretKey: KEY, webhookSecret: `whsec_${KEY}`, apiURL: stripe.url }), formURL: 'http://localhost:3000/form/:id' }, { collections: [courses] })
  site.payload.sendEmail = mail as never
  for (const level of ['error', 'warn'] as const) site.payload.logger[level] = ((entry: { msg: string }) => { errors.push(entry.msg) }) as never
})
afterAll(() => stripe.close())
afterEach(() => { vi.useRealTimers(); mail.mockClear(); errors.length = 0; mayEdit = true; away = false; stripe.trouble.length = 0; stripe.listen(undefined) })

const online = () => stripe.listen(async (event) => {
  const { status } = await site.request('POST', '/forms/payments/webhook', undefined, { raw: event.body, headers: { 'stripe-signature': event.signature } })
  if (status !== 200) throw new Error(`The webhook answered ${status}.`)
})
const full = { overrideAccess: true, showHiddenFields: true } as const
const definition = (more: object = {}, sourced = true): FormDefinition => ({ ...more, pages: [{ id: 'p', questions: [
  { id: 'email', type: 'email', label: 'Email', required: true },
  ...(sourced ? [{ id: 'course', type: 'checkboxes', label: 'Course', settings: { choicesFrom: 'courses' } }] : []),
] }] })
const PAID = { payment: { currency: 'EUR', description: 'Course', amount: 25 } }
const LIST = { places: { waitingList: true } }
const form = async (more: object = {}, followUps?: FollowUp[]) => (await site.createForm({ definition: definition(more), ...(followUps && { followUps }) })).id
const course = async (title: string, places: number | null = 1) => await site.payload.create({ collection: 'courses', data: { title, places }, ...full } as never) as any
const change = (id: unknown, data: object) => site.payload.update({ collection: 'courses', id, data, ...full } as never)
const publish = (id: unknown, next: FormDefinition) => site.payload.update({ collection: 'forms', id, data: { definition: next, _status: 'published' }, ...full } as never)
const live = async (id: unknown) => (await getLiveForm(site.payload, id as never))!
/** The id of the choice with this title. */
const pickOf = async (id: unknown, title: string) => ((await live(id)).definition.pages[0]!.questions.find((one) => one.id === 'course')!.settings!.choices as { id: string; label: string }[]).find(({ label }) => label === title)!.id
let count = 0
const send = async (id: unknown, title: string) => {
  const pick = await pickOf(id, title)
  return (await site.submit(id, { version: (await live(id)).version, page: 'http://localhost:3000/courses', answers: { email: `person${++count}@example.com`, course: [pick] }, shown: { course: { [pick]: { label: title } } } })).body
}
const all = async (id: unknown) => (await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, sort: 'createdAt', ...full } as never)).docs as any[]
const ask = async (id: unknown, token: string, more: object = {}) => (await site.request('POST', `/forms/${id}/payment`, { token, ...more })).body.payment
const place = async (response: any, booking: string, more: object = {}) => site.request('POST', `/form-responses/${response.id}/place`, { booking, ...more }, { as: site.tokens.editor })
const places = async (id: unknown) => (await site.request('GET', `/forms/${id}/places`, undefined, { as: site.tokens.editor })).body
const sessionIn = (url: string) => url.split('/').at(-1)!
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })

describe('a course that costs something', () => {
  it('keeps its place while someone pays, in every form, and gives it back when they don’t', async () => {
    await course('Kept')
    const [paid, free] = [await form(PAID), await form()]
    online()
    const { payment } = await send(paid, 'Kept')
    expect(await send(free, 'Kept')).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    await stripe.expire(sessionIn(payment.url))
    expect(await send(free, 'Kept')).toMatchObject({ ok: true, booking: 'confirmed' })
    expect(await ask(paid, payment.token, { pay: true })).toMatchObject({ state: 'unpaid', place: 'full' })
  })

  it('is free again when someone opens another form that offers it, also if Stripe couldn’t say that the page has expired', async () => {
    await course('Forgotten')
    const [paid, free] = [await form(PAID), await form()]
    await send(paid, 'Forgotten')
    later(40)
    expect((await live(free)).places!.full).not.toContain(`course:${await pickOf(free, 'Forgotten')}`)
    expect((await all(paid))[0]).toMatchObject({ payment: 'unpaid', booking: 'canceled' })
    expect(await send(free, 'Forgotten')).toMatchObject({ booking: 'confirmed' })
  })

  it('goes to who waits in another form before someone who comes back to pay', async () => {
    await course('Queue')
    const [paid, lists] = [await form(PAID), await form(LIST)]
    online()
    const { payment } = await send(paid, 'Queue')
    expect(await send(lists, 'Queue')).toMatchObject({ booking: 'waiting' })
    await stripe.expire(sessionIn(payment.url))
    // The same words as when it is full. Nobody hears that someone waits.
    expect(await ask(paid, payment.token, { pay: true })).toEqual({ state: 'unpaid', amount: 25, currency: 'EUR', test: true, place: 'full' })
    expect((await all(paid))[0]).toMatchObject({ booking: 'canceled' })
    const [waits] = await all(lists)
    expect((await place(waits, 'confirmed')).body).toMatchObject({ booking: 'confirmed' })
    // Once nobody waits and there is a place, they can.
    await place(waits, 'canceled')
    expect((await ask(paid, payment.token, { pay: true })).url).toBeTruthy()
  })

  it('goes to who waits before someone whose money comes too late, and the team hears of it', async () => {
    await course('Late')
    const [paid, lists] = [await form(PAID, [{ id: 'f', type: 'email', to: { question: 'email' }, subject: 'thanks', message: 'Hello' }]), await form(LIST)]
    const { payment } = await send(paid, 'Late')
    await send(lists, 'Late')
    const [response] = await all(paid)
    // Their time was over, and Stripe couldn't be asked to close the page.
    const { givePlacesBack } = await import('../../src/server/places.js')
    const { contextOf } = await import('../../src/server/plugin.js')
    await site.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: response.id } }, data: { booking: 'canceled', paymentHold: 'ended' } } as never)
    await givePlacesBack(contextOf(site.payload), site.payload, { form: paid, id: response.id })
    online()
    await stripe.pay(sessionIn(payment.url))
    expect((await all(paid))[0]).toMatchObject({ payment: 'paid', booking: 'canceled' })
    expect(await ask(paid, payment.token)).toEqual({ state: 'paid', amount: 25, currency: 'EUR', test: true, place: 'missing' })
    expect(errors.join()).toContain('is paid, but has no place')
    expect(mail).not.toHaveBeenCalled()
    // The team decides who is next.
    expect((await place(response, 'confirmed')).body).toMatchObject({ booking: 'confirmed' })
    expect(mail).toHaveBeenCalledTimes(1)
  })

  it('keeps its place for someone who couldn’t get to Stripe yet, also when the collection can’t be read for a moment', async () => {
    await course('Away')
    const paid = await form(PAID)
    stripe.trouble.push('fail', 'fail')
    const { payment } = await send(paid, 'Away')
    expect(payment.url).toBeUndefined()
    away = true
    const { status } = await site.request('POST', `/forms/${paid}/payment`, { token: payment.token, pay: true })
    away = false
    expect(status).toBe(503)
    expect((await all(paid))[0]).toMatchObject({ booking: 'confirmed', paymentHold: 'held' })
    expect((await ask(paid, payment.token, { pay: true })).url).toBeTruthy()
  })

  it('takes no new payment once it isn’t offered anymore, but one that is open still works', async () => {
    const made = await course('Over', 5)
    const paid = await form(PAID)
    online()
    const [first, second] = [await send(paid, 'Over'), await send(paid, 'Over')]
    await change(made.id, { open: false })
    expect((await ask(paid, first.payment.token, { pay: true })).url).toBe(first.payment.url)
    await stripe.pay(sessionIn(first.payment.url))
    expect(await ask(paid, first.payment.token)).toEqual({ state: 'paid', amount: 25, currency: 'EUR', test: true })
    await stripe.expire(sessionIn(second.payment.url))
    expect(await ask(paid, second.payment.token, { pay: true })).toMatchObject({ state: 'unpaid', closed: true })
    await change(made.id, { open: true })
    expect((await ask(paid, second.payment.token, { pay: true })).url).toBeTruthy()
  })

  it('can still be paid by someone from the waiting list whom the team gives a place after sign-up is over', async () => {
    const made = await course('Closed')
    const paid = await form({ ...PAID, ...LIST })
    online()
    await send(paid, 'Closed')
    const { payment } = await send(paid, 'Closed')
    expect(payment.state).toBe('waiting')
    await change(made.id, { open: false })
    const [first, second] = await all(paid)
    await place(first, 'canceled')
    expect((await place(second, 'confirmed')).body).toMatchObject({ booking: 'confirmed' })
    const { url } = await ask(paid, payment.token, { pay: true })
    expect(url).toBeTruthy()
    await stripe.pay(sessionIn(url))
    expect((await all(paid))[1]).toMatchObject({ payment: 'paid', booking: 'confirmed' })
  })

  it('gets its place back also from a form that no longer asks for a course', async () => {
    // Without a limit at first, so the response says nothing about a place.
    const made = await course('Dropped', null)
    const [paid, free] = [await form(PAID), await form()]
    online()
    const { payment } = await send(paid, 'Dropped')
    await change(made.id, { places: 1 })
    await publish(paid, definition(PAID, false))
    expect(await send(free, 'Dropped')).toMatchObject({ ok: false })
    await stripe.expire(sessionIn(payment.url))
    expect(await send(free, 'Dropped')).toMatchObject({ booking: 'confirmed' })
  })
})

describe('what the team sees', () => {
  it('is how full a course is in all forms, but only who waits in this one', async () => {
    await course('Seen', 2)
    const [one, two] = [await form(LIST), await form(LIST)]
    await send(one, 'Seen'); await send(two, 'Seen'); await send(two, 'Seen')
    const pick = await pickOf(one, 'Seen')
    const mine = async (id: unknown) => { const { pools, ...rest } = await places(id); return { ...rest, pool: pools.find(({ pool }: any) => pool === `course:${pick}`) } }
    expect(await mine(one)).toEqual({ waiting: 0, waitingList: true, pool: { pool: `course:${pick}`, label: 'Seen', max: 2, taken: 2 } })
    expect(await mine(two)).toMatchObject({ waiting: 1 })
    // One comes free, and visitors still can't have it.
    expect((await place((await all(one))[0], 'canceled')).status).toBe(200)
    expect((await mine(one)).pool).toEqual({ pool: `course:${pick}`, label: 'Seen', max: 2, taken: 1, kept: true })
    expect((await live(one)).places!.full).toContain(`course:${pick}`)
  })

  it('names a course once, also when two questions offer it', async () => {
    await course('Twice', 3)
    const both = definition()
    both.pages[0]!.questions.push({ id: 'second', type: 'checkboxes', label: 'Second choice', settings: { choicesFrom: 'courses' } })
    const { id } = await site.createForm({ definition: both })
    expect((await places(id)).pools.filter(({ label }: any) => label === 'Twice')).toHaveLength(1)
  })

  it('says at once that only someone who may edit the course can give more places in it', async () => {
    await course('Rules')
    const id = await form(LIST)
    await send(id, 'Rules'); await send(id, 'Rules')
    const [, waits] = await all(id)
    mayEdit = false
    // Without `over`, so that nobody is asked a question whose answer doesn't count.
    for (const over of [false, true]) {
      const { status, body } = await place(waits, 'confirmed', { over })
      expect([status, body.error]).toEqual([403, 'overNotAllowed'])
      expect(JSON.stringify(body)).not.toContain('Rules')
    }
    mayEdit = true
    expect((await place(waits, 'confirmed')).body).toMatchObject({ error: 'full' })
    expect((await place(waits, 'confirmed', { over: true })).body).toMatchObject({ booking: 'confirmed' })
  })

  it('has a column for places in the CSV file', async () => {
    await course('Listed')
    const id = await form()
    await send(id, 'Listed')
    expect((await site.text(`/forms/${id}/export`, site.tokens.editor)).body).toContain('Has a place')
  })
})
