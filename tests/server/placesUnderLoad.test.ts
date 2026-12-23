import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { getLiveForm, runFormTasks, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'
import { createSite, databaseName, key, type Site } from './fixture.js'

const course = (places: FormDefinition['places']): FormDefinition => ({ places, pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }] }] })
let site: Site
beforeAll(async () => { site = await createSite() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
let count = 0
const send = (id: unknown, on = site) => on.submit(id, { answers: { email: `load${++count}@example.com` } })
const responses = async (id: unknown, on = site) => (await on.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, sort: 'createdAt', showHiddenFields: true, overrideAccess: true } as never)).docs as any[]
const register = async (id: unknown, on = site) => await on.payload.findByID({ collection: 'form-places', id: String(id), showHiddenFields: true, overrideAccess: true } as never) as any
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
const decide = (response: any, booking: string, on = site) => on.request('POST', `/form-responses/${response.id}/place`, { booking }, { as: on.tokens.editor })
/** Does something right before the first write that matches. */
function before(matches: (args: any) => boolean, act: () => Promise<unknown>) {
  const real = site.payload.db.updateOne
  let done = false
  vi.spyOn(site.payload.db, 'updateOne').mockImplementation((async (args: any) => {
    if (!done && matches(args)) { done = true; await act() }
    return real.call(site.payload.db, args)
  }) as never)
}

it('looking at a form changes nothing, however many look', async () => {
  const { id } = await site.createForm({ definition: course({ max: 3 }) })
  await send(id)
  await getLiveForm(site.payload, id)
  const { revision } = await register(id)
  for (let turn = 0; turn < 5; turn++) await getLiveForm(site.payload, id)
  expect((await register(id)).revision).toBe(revision)
  // Once more when nothing from before can turn up anymore, and then never again.
  later(12)
  for (let turn = 0; turn < 3; turn++) await getLiveForm(site.payload, id)
  expect((await register(id)).revision).toBe(revision + 1)
})

it('someone who only looks doesn’t fail when others are faster', async () => {
  const { id } = await site.createForm({ definition: course({ max: 3 }) })
  const real = site.payload.db.updateOne
  vi.spyOn(site.payload.db, 'updateOne').mockImplementation((async (args: any) => (args.collection === 'form-places' ? null : real.call(site.payload.db, args))) as never)
  expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [] })
})

const readsNothing: [string, FormsPluginOptions][] = [
  ['their rule never opens responses', { access: { manage: ({ req }) => (req.user ? { _status: { equals: 'published' } } : false) } }],
  ['the site limits who reads them', { overrides: { responses: (responses) => ({ ...responses, access: { ...responses.access, read: async (args) => { const allowed = await responses.access!.read!(args); return allowed && { and: [allowed === true ? {} : allowed, { status: { equals: 'done' } }] } } } }) } }],
]
it.each(readsNothing)('how full it is stays with those who read every response: %s', async (_, options) => {
  const own = await createSite(options)
  const { id } = await own.createForm({ definition: course({ max: 3 }) })
  await send(id, own)
  expect((await own.request('GET', `/form-responses?where[form][equals]=${id}`, undefined, { as: own.tokens.editor })).body.totalDocs).toBe(0)
  expect((await own.request('GET', `/forms/${id}/places`, undefined, { as: own.tokens.editor })).status).toBe(404)
})

it('the regular tasks correct what a crash left behind', async () => {
  const { id } = await site.createForm({ definition: course({ max: 3 }) })
  await send(id); await send(id)
  const [first] = await responses(id)
  // The server stopped right after the first step of canceling.
  await site.payload.db.updateOne({ collection: 'form-responses', id: first.id, data: { booking: 'canceled' } } as never)
  later(12)
  await runFormTasks(site.payload)
  expect(Object.keys((await register(id)).ledger.taken)).toHaveLength(1)
})

it('deleting gives the place back whatever the caller wants to see', async () => {
  const { id } = await site.createForm({ definition: course({ max: 1 }) })
  await send(id)
  const [first] = await responses(id)
  expect((await site.request('DELETE', `/form-responses/${first.id}?select[note]=true`, undefined, { as: site.tokens.editor })).status).toBe(200)
  expect((await send(id)).body).toMatchObject({ booking: 'confirmed' })
})

it.skipIf(databaseName === 'postgres')('a copy is told the truth when the first request was luckier', async () => {
  const { id } = await site.createForm({ definition: course({ max: 1 }) })
  await send(id)
  const [first] = await responses(id)
  const body = { key: key(), answers: { email: 'copy@example.com' } }
  let release = () => {}
  const gate = new Promise<void>((done) => { release = done })
  let held = false
  const real = site.payload.findByID.bind(site.payload)
  vi.spyOn(site.payload, 'findByID').mockImplementation((async (args: any) => {
    if (!held && args.collection === 'form-responses' && args.select?.answers) { held = true; await gate }
    return real(args)
  }) as never)
  const original = site.submit(id, body)
  while (!held) await new Promise((done) => setTimeout(done, 5))
  // The copy finds it full. Before it tidies up, a place comes free, and the original gets it.
  before(({ collection, data }) => collection === 'form-responses' && data.state === 'cancelled', async () => {
    await site.payload.delete({ collection: 'form-responses', id: first.id, overrideAccess: true } as never)
    release()
    await original
  })
  const copy = await site.submit(id, body)
  expect([(await original).body, copy.body]).toEqual([{ ok: true, booking: 'confirmed' }, { ok: true, booking: 'confirmed' }])
  expect(await responses(id)).toHaveLength(1)
})

it.skipIf(databaseName === 'postgres')('someone whose place came too late still waits', async () => {
  const { id } = await site.createForm({ definition: course({ max: 1, waitingList: true }) })
  await send(id); await send(id)
  const [first, second] = await responses(id)
  await decide(first, 'canceled')
  // It takes so long that the regular tasks give up on it in between.
  before(({ collection }) => collection === 'form-places', async () => { later(3); await runFormTasks(site.payload) })
  expect((await decide(second, 'confirmed')).body.ok).toBe(false)
  const { taken, waiting } = (await register(id)).ledger
  expect([(await responses(id))[1].booking, Object.keys(taken), Object.keys(waiting)]).toEqual(['waiting', [], [second.id]])
  // Nobody passes them, and they can still get it.
  expect((await send(id)).body).toMatchObject({ booking: 'waiting' })
  vi.restoreAllMocks()
  expect((await decide(second, 'confirmed')).body).toMatchObject({ booking: 'confirmed' })
})

it('a response in the trash keeps its place', async () => {
  const own = await createSite({ overrides: { responses: (responses) => ({ ...responses, trash: true }) } })
  const { id } = await own.createForm({ definition: course({ max: 1 }) })
  await send(id, own)
  const [first] = await responses(id, own)
  const trash = (deletedAt: string | null) => own.payload.update({ collection: 'form-responses', id: first.id, trash: true, data: { deletedAt }, overrideAccess: true } as never)
  await trash(new Date().toISOString())
  later(12)
  await runFormTasks(own.payload)
  expect((await send(id, own)).body).toMatchObject({ error: 'full' })
  await trash(null)
  expect((await responses(id, own)).filter(({ booking }) => booking === 'confirmed')).toHaveLength(1)
})
