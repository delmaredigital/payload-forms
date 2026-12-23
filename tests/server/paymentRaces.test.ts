import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { runFormTasks, type FollowUp, type FormDefinition } from '../../src/index.js'
import { stripePayments } from '../../src/stripe/index.js'
import { createSite, orAgain, type Site } from './fixture.js'
import { fakeStripe, type FakeEvent, type FakeStripe } from './fakeStripe.js'

/*
 * What happens when a payment and something else change the same response at the
 * same moment. The database answers late here, by a different time for every
 * call, and each case runs many times. `PAYMENT_RACES=250` for a long run.
 */

const ROUNDS = Number(process.env.PAYMENT_RACES ?? 16)
const TIME = 60_000 + ROUNDS * 3_000
const KEY = 'sk_test_main'
let stripe: FakeStripe
let site: Site
const errors: string[] = []
const mail = vi.fn(async (_: any) => undefined)

/** Runs inside the next update through Payload, after it has read the response and before it writes. */
let during: ((id: string) => Promise<unknown>) | undefined
const paidSite = async (options: object = {}) => {
  const made = await createSite({
    submissions: { rateLimit: false }, payments: stripePayments({ secretKey: KEY, webhookSecret: `whsec_${KEY}`, apiURL: stripe.url }), formURL: 'http://localhost:3000/form/:id',
    overrides: { responses: (collection: any) => ({ ...collection, hooks: { ...collection.hooks, beforeChange: [...collection.hooks.beforeChange, async ({ data, operation, originalDoc }: any) => { const run = during; if (operation === 'update' && run) { during = undefined; await run(originalDoc.id) } return data }] } }) },
    ...options,
  } as never)
  made.payload.sendEmail = mail as never
  for (const level of ['error', 'warn'] as const) made.payload.logger[level] = ((entry: { msg: string }) => { errors.push(entry.msg) }) as never
  return made
}
/** As if the database were on another machine. */
function slowly(max = 25) {
  const db = site.payload.db as any
  const fast: Record<string, any> = {}
  for (const name of ['find', 'findOne', 'updateOne', 'create', 'deleteOne', 'deleteMany', 'count']) {
    fast[name] = db[name]
    db[name] = async function (this: unknown, ...args: unknown[]) { await wait(Math.random() * max); return fast[name].apply(this, args) }
  }
  return () => { Object.assign(db, fast) }
}
const wait = (time: number) => new Promise((done) => setTimeout(done, time))
/** Four at a time: enough to overlap, without making the machine the slowest part. */
async function rounds(work: (round: number) => Promise<void>, count = ROUNDS) {
  let next = 0
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < count) await work(next++) }))
}

const hook = (event: FakeEvent) => site.request('POST', '/forms/payments/webhook', undefined, { raw: event.body, headers: { 'stripe-signature': event.signature } })
const online = () => stripe.listen(async (event) => { const { status } = await hook(event); if (status !== 200) throw new Error(`The webhook answered ${status}.`) })
const course = (max?: number): FormDefinition => ({
  ...(max && { places: { max } }), payment: { currency: 'EUR', amount: 25, description: 'Bread course' },
  pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }] }],
})
const thanks: FollowUp[] = [{ id: 'f', type: 'email', to: { question: 'email' }, subject: 'thanks', message: 'Hello' }]
let count = 0
const send = async (id: unknown) => (await site.submit(id, { answers: { email: `person${++count}@example.com` }, page: 'http://localhost:3000/courses' })).body.payment as { url: string; token: string; state: string }
const ask = async (id: unknown, token: string, more: object = {}) => (await site.request('POST', `/forms/${id}/payment`, { token, ...more })).body.payment as { url?: string; state: string; place?: string } | undefined
const responseOf = (token: string) => token.split('.')[1]!
const sessionIn = (url: string) => url.split('/').at(-1)!
const get = async (id: string) => await site.payload.findByID({ collection: 'form-responses', id, disableErrors: true, showHiddenFields: true, overrideAccess: true } as never) as any
const pagesOf = (id: string) => stripe.sessions().filter(({ metadata }) => metadata.payload_forms_response === id)
const as = () => ({ as: site.tokens.editor })
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })

const ok = ({ status }: { status: number }) => status === 200
/** Every way in which a team, or the site's own code, changes a response. */
const edits: Record<string, (id: string, data: object) => Promise<unknown>> = {
  'the API': async (id, data) => { const { status } = await orAgain(() => site.request('PATCH', `/form-responses/${id}`, data, as()), ok); expect(status).toBe(200) },
  'the API, many at once': async (id, data) => { const { status } = await orAgain(() => site.request('PATCH', `/form-responses?where[id][equals]=${id}`, data, as()), ok); expect(status).toBe(200) },
  'the Local API': (id, data) => orAgain(() => site.payload.update({ collection: 'form-responses', id, data, overrideAccess: true } as never)),
}

beforeAll(async () => { stripe = await fakeStripe(); site = await paidSite() })
afterAll(() => stripe.close())
afterEach(() => { vi.useRealTimers(); mail.mockClear(); errors.length = 0; stripe.listen(undefined); during = undefined })

describe('an edit by the team', () => {
  describe.each(Object.keys(edits))('through %s', (way) => {
    const edit = edits[way]!
    it('leaves a payment that arrives in the meantime', async () => {
      const { id } = await site.createForm({ definition: course(5), followUps: thanks })
      const { url, token } = await send(id)
      const response = responseOf(token)
      online()
      during = () => stripe.pay(sessionIn(url))
      await edit(response, { note: 'Called', status: 'open' })
      expect(await get(response)).toMatchObject({ payment: 'paid', booking: 'confirmed', note: 'Called', status: 'open', paymentAttempt: { over: true, session: sessionIn(url) } })
      expect((await ask(id, token, { pay: true }))!.state).toBe('paid')
      expect(pagesOf(response)).toHaveLength(1)
      // So does a refund.
      during = () => stripe.refund(sessionIn(url), 1000)
      await edit(response, { note: 'Called again' })
      expect(await get(response)).toMatchObject({ payment: 'partlyRefunded', paymentRefunded: 10, note: 'Called again' })
      expect(mail).toHaveBeenCalledTimes(1)
    })
    it('can’t write what belongs to the server', async () => {
      const { id } = await site.createForm({ definition: course(5) })
      const { token } = await send(id)
      const response = responseOf(token)
      const before = await get(response)
      await edit(response, { payment: 'paid', paymentAmount: 1, paymentCurrency: 'USD', paymentRefunded: 3, paymentTest: false, paymentReference: 'x', paymentLink: 'https://x.example', paidAt: new Date().toISOString(), paymentAccount: 'x', paymentHold: null, paymentAttempt: null, paymentRevision: 99, paymentCheckAt: null, booking: 'canceled', state: 'accepted', todo: {}, turn: 'x', later: [], note: 'Mine' })
      // Payload 4 also says who did it.
      const { updatedAt: _, updatedBy: ____, note, ...after } = await get(response)
      const { updatedAt: __, note: ___, ...was } = before
      expect(note).toBe('Mine')
      expect(after).toEqual(was)
    })
  })

  it('keeps what someone else changed at the same moment', async () => {
    const { id } = await site.createForm({ definition: course() })
    const response = responseOf((await send(id)).token)
    const { docs: [editor] } = await site.payload.find({ collection: 'users', limit: 1, overrideAccess: true } as never) as any
    during = () => edits['the API']!(response, { status: 'done', assignee: editor.id })
    await edits['the API']!(response, { note: 'Mine' })
    expect(await get(response)).toMatchObject({ note: 'Mine', status: 'done', assignee: { id: editor.id } })
    // Both can be emptied, and a status that isn't one is still refused.
    await edits['the API']!(response, { note: '', assignee: null })
    expect((await get(response)).assignee ?? null).toBeNull()
    expect((await get(response)).note || null).toBeNull()
    expect((await site.request('PATCH', `/form-responses/${response}`, { status: 'x' }, as())).status).toBe(400)
  })

  it('never hides a payment, at any moment', async () => {
    const { id } = await site.createForm({ definition: course(5_000) })
    const fast = slowly()
    online()
    const wrong: string[] = []
    let overlaps = 0
    try {
      await rounds(async (round) => {
        const first = await send(id)
        const response = responseOf(first.token)
        await stripe.expire(sessionIn(first.url))
        // Pressing Pay again, paying and getting money back, each while someone writes a note.
        const noted = (text: string) => wait(Math.random() * 120).then(() => Object.values(edits)[round % 3]!(response, { note: text })).then(() => { overlaps++ })
        const [reply] = await Promise.all([ask(id, first.token, { pay: true }), noted('one')])
        const session = sessionIn(reply!.url!)
        await Promise.all([stripe.pay(session), noted('two')])
        await Promise.all([stripe.refund(session, 500), noted('three')])
        const doc = await get(response)
        if (doc.payment !== 'partlyRefunded' || doc.note !== 'three' || doc.booking !== 'confirmed' || doc.paymentHold || pagesOf(response).filter(({ payment_status }) => payment_status === 'paid').length !== 1) wrong.push(`${doc.payment}/${doc.booking}/${doc.paymentHold}/${doc.note}`)
      })
    } finally { fast() }
    console.info(`Edits during a payment: ${overlaps}, wrong: ${wrong.length}`)
    expect(wrong).toEqual([])
  }, TIME)
})

describe('a page that the response no longer knows', () => {
  const forget = (id: string, data: object) => site.payload.db.updateOne({ collection: 'form-responses', id, data } as never)
  it('is found again by its event, and nobody pays a second time before that', async () => {
    const { id } = await site.createForm({ definition: course(5), followUps: thanks })
    const { url, token } = await send(id)
    const response = responseOf(token)
    const { paymentAttempt } = await get(response)
    await stripe.pay(sessionIn(url))
    const event = stripe.events.at(-1)!
    // As an older copy of the response would have it.
    const { session: _, ...attempt } = paymentAttempt
    await forget(response, { paymentAttempt: { ...attempt, number: 0 } })
    later(1)
    expect((await ask(id, token, { pay: true }))?.url).toBeUndefined()
    expect(pagesOf(response)).toHaveLength(1)
    expect(errors.join()).toContain('already has another payment page')
    expect((await hook(event)).status).toBe(200)
    expect(await get(response)).toMatchObject({ payment: 'paid', paymentReference: stripe.session(sessionIn(url)).payment_intent, paymentAttempt: { session: sessionIn(url), over: true }, booking: 'confirmed' })
    expect(mail).toHaveBeenCalledTimes(1)
  })
  it.each(['refund', 'dispute'] as const)('is found by a %s too, also when nothing about the attempt is left', async (what) => {
    const { id } = await site.createForm({ definition: course() })
    const { url, token } = await send(id)
    await stripe.pay(sessionIn(url))
    await forget(responseOf(token), { paymentAttempt: null, paymentReference: null })
    await stripe[what](sessionIn(url))
    expect((await hook(stripe.events.at(-1)!)).status).toBe(200)
    expect(await get(responseOf(token))).toMatchObject({ payment: what === 'refund' ? 'refunded' : 'disputed', paymentReference: stripe.session(sessionIn(url)).payment_intent })
  })
  it('that has expired makes room for the next', async () => {
    const { id } = await site.createForm({ definition: course() })
    const { url, token } = await send(id)
    const { paymentAttempt: { session: _, ...attempt } } = await get(responseOf(token))
    await forget(responseOf(token), { paymentAttempt: { ...attempt, number: 0 } })
    await stripe.expire(sessionIn(url))
    expect((await hook(stripe.events.at(-1)!)).status).toBe(200)
    const again = await ask(id, token, { pay: true })
    expect(again!.url).toBeDefined()
    // A late copy of that event says nothing about the new page.
    expect((await hook(stripe.events.at(-1)!)).status).toBe(200)
    expect(await ask(id, token, { pay: true })).toMatchObject({ url: again!.url })
  })
  it('that was paid closes the one after it', async () => {
    const { id } = await site.createForm({ definition: course() })
    const { url, token } = await send(id)
    const response = responseOf(token)
    await stripe.pay(sessionIn(url))
    const event = stripe.events.at(-1)!
    await forget(response, { paymentAttempt: { ...(await get(response)).paymentAttempt, session: undefined, number: 5, over: true } })
    const second = (await ask(id, token, { pay: true }))!.url!
    expect(second).not.toBe(url)
    expect((await hook(event)).status).toBe(200)
    expect(stripe.session(sessionIn(second)).status).toBe('expired')
    expect(await get(response)).toMatchObject({ payment: 'paid', paymentAttempt: { session: sessionIn(url) } })
  })
  it('says so when both were paid', async () => {
    const { id } = await site.createForm({ definition: course() })
    const { url, token } = await send(id)
    const response = responseOf(token)
    await stripe.pay(sessionIn(url))
    const event = stripe.events.at(-1)!
    await forget(response, { paymentAttempt: { ...(await get(response)).paymentAttempt, session: undefined, number: 5, over: true } })
    const second = sessionIn((await ask(id, token, { pay: true }))!.url!)
    await stripe.pay(second)
    expect((await hook(event)).status).toBe(200)
    expect(errors.join()).toContain('paid twice')
    expect(await get(response)).toMatchObject({ payment: 'paid', paymentAttempt: { session: second } })
  })
})

describe('the last place', () => {
  it('is never paid for twice when an old page expires while someone presses Pay', async () => {
    const wrong: string[] = []
    let overlaps = 0
    const fast = slowly()
    try {
      await rounds(async () => {
        const { id } = await site.createForm({ definition: course(1) })
        const first = await send(id)
        const response = responseOf(first.token)
        await stripe.expire(sessionIn(first.url))
        const event = stripe.events.findLast(({ body }) => body.includes(sessionIn(first.url)))!
        // The event, twice, and Pay overlap. Someone else wants the place all the time.
        const others: string[] = []
        const [reply] = await Promise.all([
          ask(id, first.token, { pay: true }), wait(Math.random() * 150).then(() => hook(event)), wait(Math.random() * 300).then(() => hook(event)),
          (async () => { for (let i = 0; i < 4; i++) { await wait(Math.random() * 100); const other = await send(id).catch(() => undefined); if (other?.url) others.push(other.url) } })(),
        ])
        overlaps++
        const open = [...(reply?.url ? [reply.url] : []), ...others].filter((url) => stripe.session(sessionIn(url)).status === 'open')
        const doc = await get(response)
        // Everyone who can pay has a place, and the form has only one.
        if (open.length !== 1 || (reply?.url && (doc.booking !== 'confirmed' || doc.paymentHold !== 'held'))) wrong.push(`${open.length} can pay, ${doc.booking}/${doc.paymentHold}/${reply?.state}/${reply?.place}`)
      })
    } finally { fast() }
    console.info(`An expired page during Pay: ${overlaps}, wrong: ${wrong.length}`)
    expect(wrong).toEqual([])
  }, TIME)
})

describe('a place that the team cancels', () => {
  it('can’t be paid for afterwards, also when someone presses Pay at that moment', async () => {
    const { id } = await site.createForm({ definition: course(5_000) })
    const wrong: string[] = []
    let [overlaps, canceled] = [0, 0]
    const fast = slowly()
    online()
    try {
      await rounds(async () => {
        const first = await send(id)
        const response = responseOf(first.token)
        await stripe.expire(sessionIn(first.url))
        const [given, reply] = await Promise.all([ask(id, first.token, { pay: true }), wait(Math.random() * 200).then(() => site.request('POST', `/form-responses/${response}/place`, { booking: 'canceled' }, as()))])
        overlaps++
        // A page whose address nobody got can't be paid on.
        const open = Boolean(given?.url) && stripe.session(sessionIn(given!.url!)).status === 'open'
        const doc = await get(response)
        if (reply.status === 200) canceled++
        const pay = await ask(id, first.token, { pay: true })
        if (reply.status === 200 && (doc.booking !== 'canceled' || open || pay?.url)) wrong.push(`${reply.status}, ${doc.booking}/${doc.paymentHold}, open: ${open}, again: ${Boolean(pay?.url)}`)
      })
    } finally { fast() }
    console.info(`Canceled places during Pay: ${overlaps}, went through: ${canceled}, wrong: ${wrong.length}`)
    expect(wrong).toEqual([])
  }, TIME)
})

describe('a response that is deleted', () => {
  it('can’t be paid for afterwards', async () => {
    const { id } = await site.createForm({ definition: course(5_000) })
    const wrong: string[] = []
    const left: (() => Promise<{ status: number }>)[] = []
    let [overlaps, deleted] = [0, 0]
    const fast = slowly()
    online()
    try {
      await rounds(async () => {
        const first = await send(id)
        const response = responseOf(first.token)
        await stripe.expire(sessionIn(first.url))
        const remove = () => site.request('DELETE', `/form-responses/${response}`, undefined, as())
        const [reply, gone] = await Promise.all([ask(id, first.token, { pay: true }).catch(() => undefined), wait(Math.random() * 150).then(remove)])
        overlaps++
        if (gone.status !== 200) left.push(remove)
        const there = await get(response)
        if (gone.status === 200) deleted++
        if (!there && reply?.url && stripe.session(sessionIn(reply.url)).status === 'open') wrong.push(`deleted, but payable (${gone.status})`)
        if (there && gone.status === 200) wrong.push('still there')
      })
    } finally { fast() }
    // On MongoDB with transactions, others who are getting a place in this form come first. Afterwards it works.
    if (!process.env.MONGODB_URL) expect(left).toHaveLength(0)
    for (const remove of left) expect((await orAgain(remove, ok)).status).toBe(200)
    console.info(`Deletions during Pay: ${overlaps}, at the first try: ${deleted}, wrong: ${wrong.length}`)
    expect(wrong).toEqual([])
  }, TIME)
})

describe('a bank payment whose test keys were replaced', () => {
  it('ends, frees its place and can be deleted', async () => {
    let secretKey = KEY
    const own = await paidSite({ payments: stripePayments({ account: () => 'a', keys: () => ({ secretKey, webhookSecret: `whsec_${secretKey}` }), apiURL: stripe.url }) })
    const main = site
    site = own
    try {
      stripe.listen(async (event) => { await own.request('POST', '/forms/payments/webhook/a', undefined, { raw: event.body, headers: { 'stripe-signature': event.signature } }) })
      const { id } = await own.createForm({ definition: course(2) })
      const [one, two] = [await send(id), await send(id)]
      for (const { url, token } of [one, two]) { await stripe.pay(sessionIn(url), { later: true }); expect((await get(responseOf(token))).payment).toBe('processing') }
      const remove = (token: string) => own.request('DELETE', `/form-responses/${responseOf(token)}`, undefined, { as: own.tokens.editor })
      expect((await remove(one.token)).status).toBe(409)
      secretKey = 'sk_test_other'
      expect((await remove(one.token)).status).toBe(200)
      later(3 * 1440)
      await runFormTasks(own.payload)
      expect(await get(responseOf(two.token))).toMatchObject({ payment: 'failed', booking: 'canceled', paymentHold: 'ended' })
    } finally { site = main }
  })
})

describe('opening a full form', () => {
  it('sends the emails of a payment that it finds', async () => {
    const own = await paidSite()
    const main = site
    site = own
    try {
      const { id } = await own.createForm({ definition: course(1), followUps: thanks })
      const { url, token } = await send(id)
      await stripe.pay(sessionIn(url))
      later(60)
      await own.request('GET', `/forms/${id}/live`)
      expect((await get(responseOf(token))).payment).toBe('paid')
      expect(mail).toHaveBeenCalledTimes(1)
    } finally { site = main }
  })
})
