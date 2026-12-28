import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FormDefinition, FollowUp } from '../../src/index.js'
import { getLiveForm, runFormTasks } from '../../src/index.js'
import { newId } from '../../src/server/ids.js'
import { createSite, databaseName, key, transactions, type Site } from './fixture.js'

const course = (places?: FormDefinition['places'], monday?: number): FormDefinition => ({
  ...(places && { places }),
  pages: [{ id: 'p', questions: [
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 1, integer: true } },
    { id: 'day', type: 'radio', label: 'Day', settings: { choices: [{ id: 'mon', label: 'Monday', ...(monday && { places: { max: monday } }) }, { id: 'tue', label: 'Tuesday' }] } },
  ] }],
})
const mail = vi.fn(async (_: any) => undefined)
let site: Site
beforeAll(async () => { site = await createSite(); site.payload.sendEmail = mail as never })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); mail.mockClear() })

let count = 0
const answers = (more: object = {}) => ({ email: `person${++count}@example.com`, ...more })
const send = (id: unknown, more: object = {}, body: object = {}, on = site) => on.submit(id, { answers: answers(more), ...body })
const responses = async (id: unknown, on = site) => (await on.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, sort: 'createdAt', showHiddenFields: true, overrideAccess: true } as never)).docs as any[]
const ledger = async (id: unknown, on = site) => (await on.payload.findByID({ collection: 'form-places', id: String(id), showHiddenFields: true, overrideAccess: true } as never) as any).ledger
const booked = async (id: unknown, on = site) => (await responses(id, on)).filter(({ booking }) => booking === 'confirmed').length
const publish = (id: unknown, definition: FormDefinition, on = site) => on.payload.update({ collection: 'forms', id, data: { definition, _status: 'published' }, overrideAccess: true } as never)
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
const email = (subject: string, to: 'confirmed' | 'waiting' | 'everyone' | undefined): FollowUp => ({ id: `f-${subject}`, type: 'email', to: { question: 'email' }, subject, message: 'Hello', ...(to && { for: to }) })

describe('places', () => {
  it('closes a form when it is full', async () => {
    const { id } = await site.createForm({ definition: course({ max: 2, showLeft: true }) })
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [], left: { form: 2 } })
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    const last = await send(id)
    expect([last.status, last.body]).toEqual([409, { ok: false, error: 'full' }])
    // Nothing of someone who was sent away is kept.
    expect(await responses(id)).toHaveLength(2)
    expect((await site.request('GET', `/forms/${id}/live`)).body.places).toEqual({ full: ['form'], left: { form: 0 } })
  })

  it('says nothing about places where there are none, and not how many are left unless the form shows it', async () => {
    const { id } = await site.createForm({ definition: course() })
    expect(await getLiveForm(site.payload, id)).not.toHaveProperty('places')
    expect((await send(id)).body).toEqual({ ok: true })
    const other = await site.createForm({ definition: course({ max: 2 }) })
    expect((await getLiveForm(site.payload, other.id))!.places).toEqual({ full: [] })
  })

  it('takes a hidden question from a link like any other, but never stops anyone with a wrong one', async () => {
    const [name, , day] = course().pages[0]!.questions
    const definition: FormDefinition = { pages: [{ id: 'p', questions: [name!, { ...day!, link: 'day', hidden: true, settings: { choices: [{ id: 'mon', label: 'Monday', places: { max: 1 } }, { id: 'tue', label: 'Tuesday' }] } }] }] }
    const { id } = await site.createForm({ definition })
    expect((await send(id, { day: 'mon' })).body).toEqual({ ok: true, booking: 'confirmed' })
    expect((await send(id, { day: 'mon' })).body.answers).toEqual({ day: { code: 'choiceFull' } })
    expect((await send(id, { day: 'gone' })).body.ok).toBe(true)
    expect((await responses(id)).map(({ answers }) => answers.day)).toEqual(['mon', undefined])
  })

  it('counts everyone someone brings, and gives all places or none', async () => {
    const { id } = await site.createForm({ definition: course({ max: 4, countBy: 'people' }) })
    expect((await send(id, { people: 3 })).status).toBe(200)
    expect((await send(id, { people: 2 })).body).toEqual({ ok: false, error: 'invalidAnswers', answers: { people: { code: 'notEnoughPlaces' } } })
    await publish(id, course({ max: 4, countBy: 'people', showLeft: true }))
    expect((await send(id, { people: 2 }, { version: 2 })).body.answers).toEqual({ people: { code: 'placesLeft', limit: 1 } })
    expect((await send(id, {}, { version: 2 })).status).toBe(200)
    expect((await send(id, {}, { version: 2 })).body.error).toBe('full')
  })

  it('closes one choice and leaves the others open', async () => {
    const { id } = await site.createForm({ definition: course(undefined, 1) })
    expect((await send(id, { day: 'mon' })).status).toBe(200)
    const second = await send(id, { day: 'mon' })
    expect([second.status, second.body.answers]).toEqual([422, { day: { code: 'choiceFull' } }])
    expect((await send(id, { day: 'tue' })).status).toBe(200)
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: ['day:mon'] })
  })

  it('never gives the last place twice', async () => {
    const { id } = await site.createForm({ definition: course({ max: 5 }) })
    const replies = await Promise.all(Array.from({ length: 20 }, () => send(id)))
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(5)
    // Whoever is told that it's full can believe it.
    expect(replies.filter(({ body }) => body.error === 'full')).toHaveLength(15)
    expect(await booked(id)).toBe(5)
    expect(Object.keys((await ledger(id)).taken)).toHaveLength(5)
  })

  it('takes one place for copies of the same request', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    const body = { key: key(), answers: answers() }
    const replies = await Promise.all([1, 2, 3].map(() => site.submit(id, body)))
    expect(replies.map(({ body }) => body)).toEqual([1, 2, 3].map(() => ({ ok: true, booking: 'confirmed' })))
    expect((await site.submit(id, body)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect(await responses(id)).toHaveLength(1)
  })

  it('gives a place back when its response is deleted', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    await send(id)
    const [first] = await responses(id)
    expect((await site.request('DELETE', `/form-responses/${first.id}`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect((await send(id)).status).toBe(200)
    expect((await send(id)).status).toBe(409)
  })

  // Payload 3 leaves the promise of a transaction on the request, also when there is none.
  it.runIf(databaseName === 'sqlite')('says that a response is deleted when only its place could not be given back yet', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    await send(id)
    const [first] = await responses(id)
    const real = site.payload.db.updateOne
    vi.spyOn(site.payload.db, 'updateOne').mockImplementation(((args: any) => (args.collection === 'form-places' ? Promise.reject(new Error('No connection')) : real.call(site.payload.db, args))) as never)
    expect((await site.request('DELETE', `/form-responses/${first.id}`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect(await responses(id)).toEqual([])
  })

  it('counts those who came before there was a limit', async () => {
    const { id } = await site.createForm({ definition: course() })
    for (let i = 0; i < 3; i++) await send(id, { day: 'mon' })
    await publish(id, course({ max: 4 }, 3))
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: ['day:mon'] })
    expect((await send(id, { day: 'mon' }, { version: 2 })).body.answers).toEqual({ day: { code: 'choiceFull' } })
    expect((await send(id, { day: 'tue' }, { version: 2 })).status).toBe(200)
    expect((await send(id, { day: 'tue' }, { version: 2 })).body.error).toBe('full')
    // The live version counts, whichever one someone still has open.
    expect((await send(id, { day: 'tue' }, { version: 1 })).body.error).toBe('full')
  })

  it('keeps those who have a place when there are fewer', async () => {
    const { id } = await site.createForm({ definition: course({ max: 3 }) })
    for (let i = 0; i < 3; i++) await send(id)
    await publish(id, course({ max: 1 }))
    expect((await send(id, {}, { version: 2 })).status).toBe(409)
    expect(await booked(id)).toBe(3)
    await publish(id, course({ max: 4 }))
    expect((await send(id, {}, { version: 3 })).status).toBe(200)
    expect((await send(id, {}, { version: 3 })).status).toBe(409)
  })

  it('reads nothing private from the outside', async () => {
    const secret = await createSite({ responses: { encrypt: true } })
    const { id } = await secret.createForm({ definition: course({ max: 2 }, 1) })
    await send(id, { day: 'mon' }, {}, secret)
    // As it would be written there: random letters can say “mon” too.
    expect(JSON.stringify(await ledger(id, secret))).not.toMatch(/:mon\b|"mon"/)
    expect((await send(id, { day: 'mon' }, {}, secret)).body.answers).toEqual({ day: { code: 'choiceFull' } })
    expect((await send(id, { day: 'tue' }, {}, secret)).status).toBe(200)
    expect((await secret.request('GET', '/form-places', undefined, { as: secret.tokens.editor })).status).toBe(403)
    // A register is of no use without its form.
    await secret.payload.delete({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never)
    await secret.payload.delete({ collection: 'forms', id, overrideAccess: true } as never)
    expect((await secret.payload.count({ collection: 'form-places', overrideAccess: true } as never)).totalDocs).toBe(0)
  })
})

describe('the waiting list', () => {
  it('takes whoever comes when it is full, and says so', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }), followUps: [email('in', undefined), email('wait', 'waiting'), email('all', 'everyone')] })
    const subjects = () => mail.mock.calls.map(([{ subject }]) => subject).sort()
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect(subjects()).toEqual(['all', 'in'])
    mail.mockClear()
    const body = { key: key(), answers: answers() }
    expect((await site.submit(id, body)).body).toEqual({ ok: true, booking: 'waiting' })
    expect((await site.submit(id, body)).body).toEqual({ ok: true, booking: 'waiting' })
    expect(subjects()).toEqual(['all', 'wait'])
    expect((await responses(id)).map(({ booking }) => booking)).toEqual(['confirmed', 'waiting'])
  })

  it('lets nobody pass those who wait for the same thing', async () => {
    const { id } = await site.createForm({ definition: course({ max: 10, waitingList: true }, 1) })
    await send(id, { day: 'mon' })
    expect((await send(id, { day: 'mon' })).body.booking).toBe('waiting')
    const [first] = await responses(id)
    await site.payload.delete({ collection: 'form-responses', id: first.id, overrideAccess: true } as never)
    expect((await send(id, { day: 'mon' })).body.booking).toBe('waiting')
    expect((await send(id, { day: 'tue' })).body.booking).toBe('confirmed')
  })
})

describe('what the team decides', () => {
  const place = (response: any, booking: string, more: object = {}, as: string | undefined = site.tokens.editor) => site.request('POST', `/form-responses/${response.id}/place`, { booking, ...more }, { as })
  const status = async (id: unknown) => (await site.request('GET', `/forms/${id}/places`, undefined, { as: site.tokens.editor })).body

  it('gives someone who waits a place, and only then does what comes with it', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }), followUps: [email('in', undefined), email('wait', 'waiting')] })
    await send(id)
    await send(id)
    const [first, second] = await responses(id)
    expect(await status(id)).toEqual({ waiting: 1, waitingList: true, pools: [{ pool: 'form', max: 1, taken: 1 }] })
    mail.mockClear()
    const full = await place(second, 'confirmed')
    expect([full.status, full.body.error]).toEqual([409, 'full'])
    expect((await place(first, 'canceled')).body).toEqual({ ok: true, booking: 'canceled' })
    // Two people from the team press the button at the same moment.
    const both = await Promise.all([place(second, 'confirmed'), place(second, 'confirmed')])
    expect(both.some(({ status }) => status === 200)).toBe(true)
    expect(mail.mock.calls.map(([{ subject }]) => subject)).toEqual(['in'])
    expect((await responses(id)).map(({ booking }) => booking)).toEqual(['canceled', 'confirmed'])
    expect(await status(id)).toEqual({ waiting: 0, waitingList: true, pools: [{ pool: 'form', max: 1, taken: 1 }] })
    // Back in, although it's full. The emails were sent already.
    mail.mockClear()
    expect((await place(first, 'confirmed', { over: true })).status).toBe(200)
    expect(mail).not.toHaveBeenCalled()
    expect((await status(id)).pools).toEqual([{ pool: 'form', max: 1, taken: 2 }])
    expect((await site.text(`/forms/${id}/export?booking=confirmed`, site.tokens.editor)).body.split('\r\n')).toHaveLength(4)
  })

  it('is not for everyone', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }) })
    await send(id)
    const [first] = await responses(id)
    expect((await place(first, 'canceled', {}, site.tokens.customer)).status).toBe(404)
    expect((await site.request('POST', `/form-responses/${first.id}/place`, { booking: 'canceled' })).status).toBe(404)
    expect((await site.request('GET', `/forms/${id}/places`)).status).toBe(404)
    expect((await site.request('GET', `/forms/${id}/places`, undefined, { as: site.tokens.customer })).status).toBe(404)
    // Only through the route, which knows whether there is a place.
    await site.request('PATCH', `/form-responses/${first.id}`, { booking: 'waiting' }, { as: site.tokens.editor })
    expect((await responses(id))[0].booking).toBe('confirmed')
    expect((await place(first, 'waiting')).status).toBe(400)
  })

  it('canceling and giving at the same moment leaves one answer', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }) })
    await send(id)
    const [first] = await responses(id)
    await place(first, 'canceled')
    for (let round = 0; round < 30; round++) {
      const wanted = [['confirmed', 'canceled', 'confirmed', 'canceled'], ['confirmed', 'confirmed', 'confirmed'], ['canceled', 'confirmed', 'canceled']][round % 3]!
      await Promise.all(wanted.map((booking) => place(first, booking)))
      const [now] = await responses(id)
      expect(Object.keys((await ledger(id)).taken), `round ${round}`).toEqual(now.booking === 'confirmed' ? [first.id] : [])
    }
  })
})

describe('groups', () => {
  it('that can never fit are told so, and hold nobody up', async () => {
    const { id } = await site.createForm({ definition: course({ max: 4, countBy: 'people', waitingList: true }) })
    expect((await send(id, { people: 1000 })).body.answers).toEqual({ people: { code: 'notEnoughPlaces' } })
    expect((await send(id, { people: 2 })).body.booking).toBe('confirmed')
    expect((await send(id, { people: 3 })).body.booking).toBe('waiting')
    expect((await send(id)).body.booking).toBe('waiting')
    // Three don't fit anymore at all, so they can't be who everyone else waits for.
    await publish(id, course({ max: 2, countBy: 'people', waitingList: true }))
    for (const { id: response, booking } of await responses(id)) if (booking !== 'waiting' || Object.keys((await ledger(id)).waiting).indexOf(response) === 1) await site.payload.delete({ collection: 'form-responses', id: response, overrideAccess: true } as never)
    expect((await send(id, {}, { version: 2 })).body.booking).toBe('confirmed')
  })
})

describe('what can happen in between', () => {
  const place = (response: any, booking: string, more: object = {}) => site.request('POST', `/form-responses/${response.id}/place`, { booking, ...more }, { as: site.tokens.editor })
  const set = (id: unknown, data: object) => site.payload.db.updateOne({ collection: 'form-responses', id, data } as never)

  it('counts again after a time without limits', async () => {
    const { id } = await site.createForm({ definition: course({ max: 2 }) })
    await send(id)
    await publish(id, course())
    await send(id, {}, { version: 2 })
    later(30)
    await publish(id, course({ max: 2 }))
    expect((await send(id, {}, { version: 3 })).body.error).toBe('full')
  })

  it('knows what someone picked before that choice had a limit', async () => {
    const { id } = await site.createForm({ definition: course({ max: 5 }) })
    await send(id, { day: 'mon' })
    // As if its answer were still on its way.
    const [first] = await responses(id)
    await set(first.id, { state: 'open', booking: null })
    await publish(id, course({ max: 5 }, 1))
    expect((await send(id, { day: 'mon' }, { version: 2 })).body.answers).toEqual({ day: { code: 'choiceFull' } })
  })

  it('notices a limit that came during the spam check', async () => {
    let wait: Promise<unknown> | undefined
    const own = await createSite({ submissions: { verify: async () => { await wait; return true } } })
    const { id } = await own.createForm({ definition: course() })
    let go = () => {}
    wait = new Promise<void>((done) => { go = done })
    const slow = send(id, {}, {}, own)
    await new Promise((done) => setTimeout(done, 100))
    await publish(id, course({ max: 1 }), own)
    wait = undefined
    expect((await send(id, {}, { version: 2 }, own)).status).toBe(200)
    go()
    expect((await slow).body.error).toBe('full')
    expect(await booked(id, own)).toBe(1)
  })

  it('goes on where the server stopped while giving a place', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }), followUps: [email('in', undefined)] })
    await send(id)
    await send(id)
    const [first, second] = await responses(id)
    const at = Date.now()
    // Stopped before it got a place.
    await set(second.id, { state: 'granting', turn: 'a', todo: { files: [], followUps: second.later, at } })
    // Nobody else can decide until then. The team still sees it.
    expect((await place(second, 'canceled')).status).toBe(409)
    expect((await site.request('GET', `/form-responses/${second.id}`, undefined, { as: site.tokens.editor })).body.booking).toBe('waiting')
    later(3)
    await runFormTasks(site.payload)
    expect((await responses(id))[1]).toMatchObject({ booking: 'waiting', later: [expect.anything()] })
    expect((await responses(id))[1].state ?? null).toBeNull()
    // Stopped after it got one. The emails that belong to it still go out, once.
    await place(first, 'canceled')
    mail.mockClear()
    const store = site.payload.db.updateOne.bind(site.payload.db)
    vi.spyOn(site.payload.db, 'updateOne').mockImplementation(async (args: any) => { if (args.data.state === 'accepted') throw new Error('Gone'); return store(args) })
    if (transactions) return void vi.restoreAllMocks()
    expect((await place(second, 'confirmed')).status).toBe(503)
    vi.restoreAllMocks()
    expect((await responses(id))[1]).toMatchObject({ booking: 'waiting', state: 'granting' })
    expect((await send(id)).body.booking).toBe('waiting')
    later(6)
    await runFormTasks(site.payload)
    await runFormTasks(site.payload)
    expect((await responses(id))[1]).toMatchObject({ booking: 'confirmed' })
    expect(mail.mock.calls.map(([{ subject }]) => subject)).toEqual(['in'])
    expect(Object.keys((await ledger(id)).taken)).toEqual([second.id])
  })
})

describe('restricted answers', () => {
  it('never show in how full something is', async () => {
    const own = await createSite({ access: { readRestricted: () => false } })
    const restrict = (definition: FormDefinition, ids: string[]): FormDefinition => ({ ...definition, pages: definition.pages.map((page) => ({ ...page, questions: page.questions.map((question) => (ids.includes(question.id) ? { ...question, restricted: true } : question)) })) })
    await expect(own.createForm({ definition: restrict(course(undefined, 2), ['day']) })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('can’t have choices that can be full') }] } })
    await expect(own.createForm({ definition: restrict(course({ max: 5, countBy: 'people' }), ['people']) })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('can’t be one that only some people may see') }] } })
    // Sent while only some could see it, and open to all since then.
    const { id } = await own.createForm({ definition: restrict(course(), ['day', 'people']) })
    await send(id, { day: 'mon', people: 4 }, {}, own)
    await publish(id, course({ max: 9, countBy: 'people' }, 3), own)
    const { body } = await own.request('GET', `/forms/${id}/places`, undefined, { as: own.tokens.editor })
    expect(body.pools).toEqual([{ pool: 'form', max: 9, taken: 1 }, { pool: 'day:mon', max: 3, taken: 0 }])
  })
})

describe('when things go wrong halfway', () => {
  /** Stops right before a write that matches, does something else first, and goes on. */
  function before(matches: (args: any) => boolean, act: () => Promise<unknown>) {
    const real = site.payload.db.updateOne
    let done = false
    vi.spyOn(site.payload.db, 'updateOne').mockImplementation((async (args: any) => {
      if (!done && matches(args)) { done = true; await act() }
      return real.call(site.payload.db, args)
    }) as never)
    return () => done
  }
  const accepting = ({ collection, data }: any) => collection === 'form-responses' && data.state === 'accepted'

  // In a transaction, nobody else can come in between.
  it.skipIf(transactions)('keeps a place that was taken while other limits were published', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    let second: any
    const happened = before(accepting, async () => {
      await publish(id, course({ max: 1 }, 5))
      second = await send(id, {}, { version: 2 })
    })
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect(happened()).toBe(true)
    expect(second.body.error).toBe('full')
    expect(await booked(id)).toBe(1)
  })

  it.skipIf(transactions)('says the same to both copies, also when a place comes free in between', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }) })
    await send(id)
    const [first] = await responses(id)
    const body = { key: key(), answers: answers() }
    let copy: any
    before(accepting, async () => {
      await site.payload.delete({ collection: 'form-responses', id: first.id, overrideAccess: true } as never)
      copy = await site.submit(id, body)
    })
    const original = await site.submit(id, body)
    expect(original.body).toEqual(copy.body)
    const [response] = await responses(id)
    const { taken, waiting } = await ledger(id)
    expect(response.booking).toBe('waiting')
    expect([Object.keys(taken), Object.keys(waiting)]).toEqual([[], [response.id]])
  })

  it('puts someone back on the waiting list when the server stopped before they were told', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }) })
    await send(id); await send(id)
    const [first, second] = await responses(id)
    const { revision, ledger: stored } = await site.payload.findByID({ collection: 'form-places', id: String(id), overrideAccess: true } as never) as any
    const at = Date.now() - 20 * 60_000
    // Given a place in the register, but its response still waits.
    await site.payload.db.updateOne({ collection: 'form-places', id: String(id), data: { revision: revision + 1, ledger: { ...stored, waiting: {}, taken: { ...stored.taken, [second.id]: { form: String(id), amount: 1, pools: ['form'], at, turn: 'x', waited: stored.waiting[second.id] } } } } } as never)
    // There are few enough forms here that one round sees them all.
    await runFormTasks(site.payload)
    const now = await ledger(id)
    expect([Object.keys(now.taken), Object.keys(now.waiting)]).toEqual([[first.id], [second.id]])
  })

  it('understands what a server with 0.1 wrote to it while the site was being updated', async () => {
    const { id } = await site.createForm({ definition: course({ max: 4, countBy: 'people', waitingList: true }, 3) })
    await send(id, { day: 'mon', people: 2 })
    // Long after it was published, when nothing is counted again by itself.
    later(20)
    await getLiveForm(site.payload, id)
    const read = async () => await site.payload.findByID({ collection: 'form-places', id: String(id), showHiddenFields: true, overrideAccess: true } as never) as any
    const row = await read()
    // As 0.1 stores it: entries without a form or pools, its own version next to what it doesn't know, and no sums.
    const old = async (booking: string, people: number, more: object) => {
      const doc = await site.payload.db.create({ collection: 'form-responses', data: { version: ((await responses(id))[0] as any).version.id, form: id, status: 'new', id: newId(), key: key(), answers: { email: 'old@example.com', day: 'mon', people }, booking, takes: null } } as never) as any
      return { [doc.id]: { amount: people, picks: ['day:mon'], at: Date.now(), ...more } }
    }
    const taken = { ...row.ledger.taken, ...await old('confirmed', 1, {}) }
    const waiting = await old('waiting', 2, { for: ['form', 'day:mon'] })
    await site.payload.db.updateOne({ collection: 'form-places', id: String(id), data: { revision: row.revision + 1, ledger: { ...row.ledger, version: 'x', counted: Date.now(), taken, waiting } } } as never)
    // Said at once, not only after the next one signs up.
    expect((await getLiveForm(site.payload, id))!.places!.full).toEqual(['form', 'day:mon'])
    expect((await send(id, { day: 'tue' })).body).toEqual({ ok: true, booking: 'waiting' })
    const [first, second, third] = await responses(id)
    const place = (response: any, booking: string) => site.request('POST', `/form-responses/${response.id}/place`, { booking }, { as: site.tokens.editor })
    expect((await place(second, 'canceled')).body).toMatchObject({ booking: 'canceled' })
    expect((await place(first, 'canceled')).body).toMatchObject({ booking: 'canceled' })
    expect((await place(third, 'confirmed')).body).toMatchObject({ booking: 'confirmed' })
    const now = await ledger(id)
    expect(now).not.toHaveProperty('version')
    expect(Object.entries(now.taken).map(([one, { pools, amount }]: any) => [one, pools, amount])).toEqual([[(third as any).id, ['form', 'day:mon'], 2]])
  })

  it('gets to every form, whenever the task runs', async () => {
    const own = await createSite()
    const ids: unknown[] = []
    for (let index = 0; index < 60; index++) {
      const id = String(1000 + index)
      ids.push(id)
      await own.payload.db.create({ collection: 'form-places', data: { id, revision: 1, ledger: { version: '', counted: Date.now(), taken: { gone: { amount: 1, picks: [], at: 0 } }, waiting: {} } } } as never)
    }
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-01-01T10:00:00Z') })
    const left = async () => (await own.payload.find({ collection: 'form-places', pagination: false, overrideAccess: true } as never)).docs.filter((doc: any) => doc.ledger.taken.gone).length
    // At the same minute of every hour, as a scheduled task does.
    for (let hour = 0; hour < 40 && await left(); hour++) { await runFormTasks(own.payload); vi.setSystemTime(Date.now() + 3_600_000) }
    expect(await left()).toBe(0)
  })

  it('gives a place back when its response is deleted from the trash', async () => {
    const own = await createSite({ overrides: { responses: (collection) => ({ ...collection, trash: true }) } })
    const { id } = await own.createForm({ definition: course({ max: 1 }) })
    await send(id, {}, {}, own)
    const [first] = await responses(id, own)
    const removed = await own.request('PATCH', `/form-responses/${first.id}`, { deletedAt: new Date().toISOString() }, { as: own.tokens.editor })
    expect(removed.status).toBe(200)
    expect((await own.request('DELETE', `/form-responses/${first.id}?trash=true`, undefined, { as: own.tokens.editor })).status).toBe(200)
    expect(Object.keys((await ledger(id, own)).taken)).toEqual([])
    expect((await send(id, {}, {}, own)).status).toBe(200)
  })

  it('finds the place of a request that never finished', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    await getLiveForm(site.payload, id)
    // What a server leaves that stopped after it took the place.
    const version = ((await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, overrideAccess: true } as never)).docs[0] as any).id
    const now = new Date().toISOString()
    const data = { id: newId(), form: id, version, status: 'new', key: key(), answers: answers(), state: 'open', todo: { files: [], followUps: [] }, createdAt: now, updatedAt: now }
    await site.payload.db.create({ collection: 'form-responses', data } as never)
    const { revision, ledger: stored } = await site.payload.findByID({ collection: 'form-places', id: String(id), overrideAccess: true } as never) as any
    await site.payload.db.updateOne({ collection: 'form-places', id: String(id), data: { revision: revision + 1, ledger: { ...stored, taken: { [data.id]: { form: String(id), amount: 1, pools: ['form'], at: Date.now() } } } } } as never)
    expect((await send(id)).body.error).toBe('full')
    later(11)
    if (transactions) await runFormTasks(site.payload)
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect(await responses(id)).toHaveLength(1)
  })

  it('holds no place for a response that could not be accepted', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    const real = site.payload.db.updateOne
    let failed = false
    const spy = vi.spyOn(site.payload.db, 'updateOne').mockImplementation((async (args: any) => {
      if (!failed && accepting(args)) { failed = true; throw new Error('connection lost') }
      return real.call(site.payload.db, args)
    }) as never)
    expect((await send(id)).status).toBe(503)
    spy.mockRestore()
    expect((await send(id)).body).toEqual({ ok: true, booking: 'confirmed' })
    expect(await responses(id)).toHaveLength(1)
  })
})

describe('emails that say whether someone has a place', () => {
  const team = (more: object = {}): FollowUp => ({ id: 'team', type: 'email', to: { addresses: ['team@example.com'] }, subject: '{{_place}}', message: '{{email}}: {{_place}}', for: 'everyone', ...more }) as FollowUp
  const visitor = team({ id: 'visitor', to: { question: 'email' } })
  const subjects = () => mail.mock.calls.map(([{ subject }]) => subject)
  const decide = (id: unknown, booking: string, more: object = {}) => site.request('POST', `/form-responses/${id}/place`, { booking, ...more }, { as: site.tokens.editor })

  it('tell the team in one email for everyone, also when only a choice can be full', async () => {
    for (const definition of [course({ max: 1, waitingList: true }), course({ waitingList: true }, 1)]) {
      mail.mockClear()
      const { id } = await site.createForm({ definition, followUps: [team()] })
      await send(id, { day: 'mon' })
      await send(id, { day: 'mon' })
      expect(subjects()).toEqual(['Place confirmed', 'On the waiting list'])
      expect(mail.mock.lastCall![0].text).toMatch(/^person\d+@example\.com: On the waiting list$/)
    }
  })

  it('say how it stands when they go out, not when they were planned', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }), followUps: [team()] })
    mail.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'))
    await send(id)
    await send(id)
    const [first, second] = await responses(id)
    expect((await decide(first.id, 'canceled')).status).toBe(200)
    expect((await decide(second.id, 'confirmed')).status).toBe(200)
    mail.mockClear()
    later(3)
    expect(await runFormTasks(site.payload)).toMatchObject({ sent: 2 })
    expect(subjects().sort()).toEqual(['Place canceled', 'Place confirmed'])
  })

  it('can’t be published without a limit, and say nothing to someone who came after the limits were gone', async () => {
    await expect(site.createForm({ definition: course(), followUps: [team()] })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('no longer limits its places') }] } })
    const { id } = await site.createForm({ definition: course({ max: 5 }), followUps: [team({ subject: 'New {{_place}}' })] })
    await site.payload.update({ collection: 'forms', id, data: { definition: course(), followUps: [], _status: 'published' }, overrideAccess: true } as never)
    // Opened before that, so it has the emails of the first version.
    expect((await send(id)).body).toEqual({ ok: true })
    expect(subjects()).toEqual(['New'])
  })

  it('use the language of the email, and the site’s own words', async () => {
    const languages = await createSite({}, { plugins: [(config) => ({ ...config, localization: { locales: ['de', 'fr'], defaultLocale: 'de' } as never, i18n: { ...config.i18n, translations: { ...config.i18n?.translations, de: { payloadForms: { 'Place confirmed': 'Platz fix' } }, sv: { payloadForms: { 'Place confirmed': 'Plats bekräftad' } } } } as never })] })
    languages.payload.sendEmail = mail as never
    const { id } = await languages.createForm({ definition: course({ max: 4, waitingList: true }), followUps: [team(), visitor] })
    const got = async (locale: string) => {
      mail.mockClear()
      await send(id, {}, { locale }, languages)
      return Object.fromEntries(mail.mock.calls.map(([{ to, subject }]) => [Array.isArray(to) ? 'team' : 'visitor', subject]))
    }
    expect(await got('fr_CH')).toEqual({ team: 'Platz fix', visitor: 'Place confirmée' })
    expect(await got('de_AT')).toEqual({ team: 'Platz fix', visitor: 'Platz fix' })
    expect(await got('sv')).toEqual({ team: 'Platz fix', visitor: 'Plats bekräftad' })
    expect(await got('da')).toEqual({ team: 'Platz fix', visitor: 'Place confirmed' })
    expect(await got('de-CH')).toEqual({ team: 'Auf der Warteliste', visitor: 'Auf der Warteliste' })
  })

  it('are in the language of the text around them, when the form isn’t in the visitor’s', async () => {
    const languages = await createSite({}, { plugins: [(config) => ({ ...config, localization: { locales: ['de', 'fr'], defaultLocale: 'de' } as never })] })
    languages.payload.sendEmail = mail as never
    const definition = course({ max: 8 })
    definition.pages[0]!.questions.push({ id: 'lunch', type: 'checkbox', label: { de: 'Mittagessen?' } }, { id: 'bus', type: 'checkbox', label: { en: 'Bus?', de: 'Bus nötig?' } })
    const { id } = await languages.createForm({ definition, followUps: [team({ to: { question: 'email' }, subject: { de: 'Anmeldung {{_place}}' }, message: { de: 'Danke! {{_place}}\n\n{{answers}}', fr: 'Merci ! {{_place}}\n\n{{answers}}' } })] })
    const got = async (locale?: string) => { await send(id, { lunch: true, bus: false }, locale ? { locale } : {}, languages); return mail.mock.lastCall![0] }
    const french = await got('fr')
    expect(french.subject).toBe('Anmeldung Platz bestätigt')
    expect(french.text).toContain('Merci ! Place confirmée')
    expect(french.text).toContain('Mittagessen?\nJa')
    // Without a language, the site's own counts for the questions too.
    const none = await got()
    expect(none.subject).toBe('Anmeldung Platz bestätigt')
    expect(none.text).toContain('Danke! Platz bestätigt')
    expect(none.text).toContain('Mittagessen?\nJa\n\nBus nötig?\nNein')
    expect((await got('en')).text).toContain('Mittagessen?\nJa\n\nBus?\nNo')
  })

  it('use the visitor’s language for the team on a site without languages of its own', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }), followUps: [team()] })
    await send(id, {}, { locale: 'de' })
    expect(subjects()).toEqual(['Platz bestätigt'])
  })
})
