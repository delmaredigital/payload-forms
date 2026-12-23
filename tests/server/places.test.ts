import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FormDefinition, FollowUp } from '../../src/index.js'
import { getLiveForm, runFormTasks } from '../../src/index.js'
import { newId } from '../../src/server/ids.js'
import { createSite, key, type Site } from './fixture.js'

const transactions = Boolean(process.env.POSTGRES_URL)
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
    expect(JSON.stringify(await ledger(id, secret))).not.toContain('mon')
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

  it('finds the place of a request that never finished', async () => {
    const { id } = await site.createForm({ definition: course({ max: 1 }) })
    await getLiveForm(site.payload, id)
    // What a server leaves that stopped after it took the place.
    const version = ((await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, overrideAccess: true } as never)).docs[0] as any).id
    const now = new Date().toISOString()
    const data = { id: newId(), form: id, version, status: 'new', key: key(), answers: answers(), state: 'open', todo: { files: [], followUps: [] }, createdAt: now, updatedAt: now }
    await site.payload.db.create({ collection: 'form-responses', data } as never)
    const { revision, ledger: stored } = await site.payload.findByID({ collection: 'form-places', id: String(id), overrideAccess: true } as never) as any
    await site.payload.db.updateOne({ collection: 'form-places', id: String(id), data: { revision: revision + 1, ledger: { ...stored, taken: { [data.id]: { amount: 1, picks: [], at: Date.now() } } } } } as never)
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
