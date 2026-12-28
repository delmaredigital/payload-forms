import type { CollectionConfig } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { choiceId, getLiveForm, type ChoiceSource, type FormDefinition } from '../../src/index.js'
import { stripePayments } from '../../src/stripe/index.js'
import { createSite, key, type Site } from './fixture.js'
import { fakeStripe, type FakeStripe } from './fakeStripe.js'

/* What courses cost, in calculations and payments. */

const KEY = 'sk_test_main'
const courses: CollectionConfig = {
  slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true },
  fields: [{ name: 'title', type: 'text' }, { name: 'price', type: 'number' }, { name: 'shown', type: 'checkbox', defaultValue: true }, { name: 'places', type: 'number' }, { name: 'evenings', type: 'array', fields: [{ name: 'name', type: 'text' }, { name: 'price', type: 'number' }] }],
}
const source: ChoiceSource = {
  name: 'courses', collection: 'courses', sort: 'title', where: () => ({ shown: { equals: true } }), places: (course) => course.places ?? null, price: (course) => course.price,
  choices: (course) => (course.evenings?.length ? course.evenings.map(({ id, name, price }: any) => ({ id, label: `${course.title}, ${name}`, price })) : { label: course.title }),
}
let stripe: FakeStripe
let site: Site
let during: (() => Promise<unknown>) | undefined
const errors: string[] = []
beforeAll(async () => {
  stripe = await fakeStripe()
  site = await createSite({
    submissions: { rateLimit: false, verify: async () => { await during?.(); during = undefined; return true } }, choiceSources: [source],
    payments: stripePayments({ secretKey: KEY, webhookSecret: `whsec_${KEY}`, apiURL: stripe.url }), formURL: 'http://localhost:3000/form/:id',
  }, { collections: [courses] })
  site.payload.logger.error = ((entry: { msg: string }) => { errors.push(entry.msg) }) as never
})
afterAll(() => stripe.close())
afterEach(async () => { errors.length = 0; stripe.listen(undefined); await site.payload.delete({ collection: 'courses', where: { id: { exists: true } }, overrideAccess: true } as never) })

const full = { overrideAccess: true, showHiddenFields: true } as const
const course = async (title: string, price: number | null, more: object = {}) => await site.payload.create({ collection: 'courses', data: { title, price, ...more }, ...full } as never) as any
const change = (id: unknown, data: object) => site.payload.update({ collection: 'courses', id, data, ...full } as never)
const definition = (more: object = {}): FormDefinition => ({ ...more, pages: [{ id: 'p', questions: [
  { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 1, integer: true } },
  { id: 'course', type: 'checkboxes', label: 'Course', settings: { choicesFrom: 'courses' } },
  { id: 'total', type: 'calculation', label: 'Total', settings: { currency: 'EUR', start: 5, parts: [{ question: 'course', times: 'people' }] } },
] }] })
const PAID = { payment: { currency: 'EUR', description: 'Course', amountFrom: 'total' } }
const form = async (more: object = {}) => (await site.createForm({ definition: definition(more) })).id
const live = async (id: unknown) => (await getLiveForm(site.payload, id as never))!
type Shown = Record<string, { label: string; price?: number }>
const send = async (id: unknown, shown: Shown, more: object = {}) =>
  (await site.submit(id, { version: 1, key: key(), page: 'http://localhost:3000/courses', answers: { course: Object.keys(shown), ...more }, shown: { course: shown } })).body
const stored = async (id: unknown) => (await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, ...full } as never)).docs as any[]
const CHANGED = { ok: false, error: 'formChanged', answers: { course: { code: 'choiceChanged' } } }

describe('the price of a course', () => {
  it('is what the form calculates with, and what is charged and kept', async () => {
    const [pottery, evenings] = [await course('Pottery', 20), await course('Baking', 12, { evenings: [{ name: 'Monday', price: 30 }, { name: 'Friday', price: null }] })]
    const id = await form(PAID)
    const [monday, friday] = evenings.evenings.map((evening: any) => choiceId(evenings, evening.id))
    const { questions } = (await live(id)).definition.pages[0]!
    // An evening without a price of its own costs what the course does.
    expect((questions[2]!.settings as any).parts[0].values).toEqual({ [choiceId(pottery)]: 20, [monday]: 30, [friday]: 12 })
    // Nothing of it is stored with the form.
    const { docs } = await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, ...full } as never) as any
    expect(docs[0].definition).toEqual(definition(PAID))
    const sent = await send(id, { [choiceId(pottery)]: { label: 'Pottery', price: 20 }, [monday]: { label: 'Baking, Monday', price: 30 } }, { people: 2, total: 1 })
    expect(sent.payment).toMatchObject({ amount: 105, currency: 'EUR' })
    expect(stripe.session(sent.payment.url.split('/').at(-1)).amount_total).toBe(10_500)
    const [response] = await stored(id)
    expect(response).toMatchObject({ answers: { total: 105 }, paymentAmount: 105, chosen: { course: { [monday]: { label: 'Baking, Monday', price: 30 } } } })
    // Later changes are for others: they pay what they saw, also when they start to pay again.
    await change(pottery.id, { price: 99 })
    await stripe.expire(sent.payment.url.split('/').at(-1))
    const again = (await site.request('POST', `/forms/${id}/payment`, { token: sent.payment.token, pay: true })).body.payment
    expect(again.amount).toBe(105)
    expect(stripe.session(again.url.split('/').at(-1)).amount_total).toBe(10_500)
  })

  it('has to be the one they saw, whether it went up or down, and also when it changes while they send', async () => {
    const made = await course('Pottery', 20)
    const [id, pick] = [await form(PAID), choiceId(made)]
    for (const price of [19, 21, undefined]) expect(await send(id, { [pick]: { label: 'Pottery', ...(price && { price }) } })).toEqual(CHANGED)
    during = () => change(made.id, { price: 25 })
    expect(await send(id, { [pick]: { label: 'Pottery', price: 20 } })).toEqual(CHANGED)
    expect(await stored(id)).toHaveLength(0)
    expect((await send(id, { [pick]: { label: 'Pottery', price: 25 } })).payment.amount).toBe(30)
  })

  it('isn’t told by a form that doesn’t calculate with it', async () => {
    const made = await course('Pottery', 98765)
    const plain = definition(); plain.pages[0]!.questions.pop()
    const { id } = await site.createForm({ definition: plain })
    expect(JSON.stringify(await live(id))).not.toContain('98765')
    expect(await send(id, { [choiceId(made)]: { label: 'Pottery' } })).toEqual({ ok: true })
    expect((await stored(id))[0].chosen.course[choiceId(made)]).not.toHaveProperty('price')
  })

  it('that is missing never means that it is free', async () => {
    const [priced, free, gratis] = [await course('Pottery', 20), await course('Baking', 15), await course('Open day', 0)]
    const id = await form(PAID)
    await change(free.id, { price: null })
    const offered = (await live(id)).definition.pages[0]!.questions[1]!.settings!.choices as any[]
    expect(offered.map(({ label }) => label)).toEqual(['Open day', 'Pottery'])
    expect(errors.join()).toContain('because it calculates with the price')
    expect(await send(id, { [choiceId(free)]: { label: 'Baking', price: 0 } })).toMatchObject({ ok: false, answers: { course: { code: 'choiceGone' } } })
    expect(await send(id, { [choiceId(gratis)]: { label: 'Open day', price: 0 }, [choiceId(priced)]: { label: 'Pottery', price: 20 } })).toMatchObject({ payment: { amount: 25 } })
    // Nobody publishes such a form without hearing of it.
    const refused = await site.payload.create({ collection: 'forms', data: { title: 'Refused', definition: definition(PAID), _status: 'published' }, ...full } as never).then(() => undefined, (error: any) => error)
    expect(JSON.stringify(refused.data)).toContain('“Baking” has no price')
    expect((await site.payload.count({ collection: 'forms', where: { title: { equals: 'Refused' } }, overrideAccess: true })).totalDocs).toBe(0)
    // Whoever closes a form isn't stopped by that.
    await site.payload.update({ collection: 'forms', id, data: { acceptingResponses: false, _status: 'published' }, ...full } as never)
    // Other forms still offer it.
    const plain = definition(); plain.pages[0]!.questions.pop()
    expect(((await live((await site.createForm({ definition: plain })).id)).definition.pages[0]!.questions[1]!.settings!.choices as any[])).toHaveLength(3)
  })

  it('that isn’t a number takes only that course out', async () => {
    const own = await createSite({ submissions: { rateLimit: false }, choiceSources: [{ ...source, price: (doc) => (doc.title === 'Broken' ? 'free' as never : doc.price) }] }, { collections: [courses] })
    vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    for (const title of ['Broken', 'Pottery']) await own.payload.create({ collection: 'courses', data: { title, price: 3 }, ...full } as never)
    const { id } = await own.createForm({ definition: definition() })
    expect(((await getLiveForm(own.payload, id))!.definition.pages[0]!.questions[1]!.settings!.choices as any[]).map(({ label }) => label)).toEqual(['Pottery'])
  })
})
