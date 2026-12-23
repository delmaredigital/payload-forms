import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRecord, getLiveForm, runFormTasks, type FormDefinition } from '../../src/index.js'
import { claim } from '../../src/server/locks.js'
import { contextOf } from '../../src/server/plugin.js'
import { createSite, definition, key, relabeled, type Site } from './fixture.js'

/*
 * What only goes wrong on MongoDB. These run on the stand-in in `fakeMongo.ts`,
 * with Payload's own adapter. All other tests here run on a real MongoDB when
 * `MONGODB_URL` is set.
 */

const limited = (max: number, more: object = {}): FormDefinition => ({ ...definition, places: { max, ...more } })
const all = async (site: Site, collection: string, where = {}) => (await site.payload.find({ collection, where, pagination: false, showHiddenFields: true, depth: 0, overrideAccess: true } as never)).docs as any[]
const answers = { email: 'a@example.com' }
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })

describe.each(['fake', 'fake-replica'] as const)('on MongoDB (%s)', (mongo) => {
  it('gives each place once, and nobody an error, when many come together', async () => {
    const site = await createSite({ submissions: { rateLimit: false } }, { mongo })
    const { id } = await site.createForm({ definition: limited(5) })
    const replies = await Promise.all(Array.from({ length: 15 }, () => site.submit(id, { answers })))
    expect(replies.map(({ status }) => status).sort()).toEqual([...Array(5).fill(200), ...Array(10).fill(409)])
    const again = { answers, key: key() }
    const other = await site.createForm({ definition: limited(5) })
    expect((await Promise.all([1, 2, 3].map(() => site.submit(other.id, again)))).map(({ body }) => body)).toEqual(Array(3).fill({ ok: true, booking: 'confirmed' }))
    expect(await all(site, 'form-responses', { form: { equals: other.id } })).toHaveLength(1)
  })

  it('never shows a response to someone who may not see its form, whatever the rule asks', async () => {
    let rule: object = {}
    const site = await createSite({
      access: { manage: ({ req }) => (req.user ? rule as never : false) },
      overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { name: 'team', type: 'text' }] }) },
    }, { mongo })
    const [mine, open] = [await site.createForm({ team: 'A' }), await site.createForm()]
    for (const { id } of [mine, open]) await site.submit(id, { answers })
    const seen = async (path: string, link: string) => (await site.request('GET', `${path}?depth=0`, undefined, { as: site.tokens.editor })).body.docs.map((doc: any) => doc[link])
    for (const [exists, form] of [[false, open], [true, mine]] as const) {
      rule = { team: { exists } }
      expect(await seen('/form-responses', 'form')).toEqual([form.id])
      expect(await seen('/form-versions', 'form')).toEqual([form.id])
      expect(await seen('/forms/versions', 'parent')).toEqual([form.id])
    }
  })

  it('takes an id in capitals for the same form', async () => {
    const site = await createSite({ submissions: { rateLimit: { max: 2 } } }, { mongo })
    const { id } = await site.createForm({ definition: limited(9) })
    const loud = String(id).toUpperCase()
    expect((await getLiveForm(site.payload, loud))!.id).toBe(id)
    const from = (form: unknown) => site.submit(form, { answers }, { 'x-forwarded-for': '203.0.113.7' })
    const replies = [await from(id), await from(loud), await from(loud)]
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 429])
    expect((await all(site, 'form-places')).map((register) => register.id)).toEqual([String(id)])
    expect(await getLiveForm(site.payload, 'not-an-id')).toBeNull()
  })

  it('stores JSON without what is undefined, as other databases do', async () => {
    const site = await createSite({}, { mongo })
    const { id } = await site.createForm()
    await site.payload.update({ collection: 'forms', id, data: { definition: { ...definition, versions: undefined, design: undefined }, _status: 'published' }, overrideAccess: true } as never)
    expect((await all(site, 'form-versions')).map((version) => version.definition)).toEqual([definition])
  })

  it('keeps a register that would be too large for a document', async () => {
    const site = await createSite({ submissions: { rateLimit: false } }, { mongo })
    const { id } = await site.createForm({ definition: limited(5_000, { showLeft: true }) })
    await site.submit(id, { answers })
    const register = (await all(site, 'form-places'))[0]
    const [entry] = Object.values(register.ledger.taken)
    const picks = Array.from({ length: 3 }, (_, at) => [`question-${at}:choice-of-many`, 1])
    const taken = Object.fromEntries(Array.from({ length: 120_000 }, () => [randomUUID(), { ...(entry as object), amount: 0, picks }]))
    const update = (ledger: unknown) => site.payload.db.updateOne({ collection: 'form-places' as never, id: register.id, data: { ledger } } as never)
    await expect(update({ ...register.ledger, taken })).rejects.toThrow(/BSONObj size|out of range/)
    await update({ ...register.ledger, taken: Object.fromEntries(Object.entries(taken).slice(0, 40_000)) })
    expect((await site.submit(id, { answers })).body).toEqual({ ok: true, booking: 'confirmed' })
    expect((await all(site, 'form-places'))[0].ledger).toEqual({ zipped: expect.any(String) })
    expect((await getLiveForm(site.payload, id))!.places).toEqual({ full: [], left: { form: 4_998 } })
  }, 60_000)

  it('makes a record once, with nothing at the same time in its transaction', async () => {
    const people = { slug: 'people', fields: [{ name: 'email', type: 'text' as const }] }
    const site = await createSite({ followUps: { actions: [createRecord({ name: 'person', label: 'x', collection: 'people' as never, fields: [{ name: 'email', label: 'Email' }] })] } }, { mongo, collections: [people] })
    const { id } = await site.createForm({ followUps: [{ id: 'f', type: 'action', action: 'person', inputs: { email: 'email' } }] })
    await site.submit(id, { answers })
    expect(await all(site, 'form-deliveries')).toMatchObject([{ status: 'sent', attempts: 1 }])
    expect(await all(site, 'people')).toHaveLength(1)
  })
})

it('finishes a deletion that stopped halfway, though MongoDB does not show what is left', async () => {
  const site = await createSite({}, { mongo: 'fake' })
  site.payload.sendEmail = vi.fn() as never
  const { id } = await site.createForm({ followUps: [{ id: 'mail', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hi' }] })
  for (let i = 0; i < 2; i++) await site.submit(id, { answers })
  const [gone, kept] = await all(site, 'form-responses')
  const real = site.payload.delete
  // The server stops once the response is gone.
  vi.spyOn(site.payload, 'delete').mockImplementation(((args: any) => (args.collection === 'form-deliveries' ? Promise.reject(new Error('The server stopped')) : real.call(site.payload, args))) as never)
  await expect(site.payload.delete({ collection: 'form-responses', id: gone.id, overrideAccess: true } as never)).rejects.toThrow()
  vi.restoreAllMocks()
  // Someone may still be at it.
  await runFormTasks(site.payload)
  expect(await all(site, 'form-deliveries')).toHaveLength(2)
  later(11)
  await runFormTasks(site.payload)
  expect((await all(site, 'form-deliveries')).map(({ response }) => response)).toEqual([kept.id])
  expect(await all(site, 'form-locks', { key: { like: 'gone:' } })).toEqual([])
})

describe('in a transaction', () => {
  it('a save that meets another one says that someone else changed the form', async () => {
    const site = await createSite({}, { mongo: 'fake-replica' })
    const { payload } = site
    const [one, two] = [await payload.db.beginTransaction(), await payload.db.beginTransaction()]
    const as = (transactionID: unknown) => ({ transactionID, payload, context: {}, headers: new Headers(), query: {} }) as never
    const { slugs } = contextOf(payload)
    expect([await claim(payload, slugs.locks, 'same', as(one)), await claim(payload, slugs.locks, 'same', as(two))]).toEqual([true, false])
    const { id } = await site.createForm()
    const seen = encodeURIComponent((await site.request('GET', `/forms/${id}?draft=true`, undefined, { as: site.tokens.editor })).body.updatedAt)
    const save = (label: string) => site.request('PATCH', `/forms/${id}?seen=${seen}`, { definition: relabeled(label), _status: 'published' }, { as: site.tokens.editor })
    expect((await Promise.all([save('A'), save('B')])).map(({ status }) => status).sort()).toEqual([200, 409])
  })

  it('an action starts over when someone else wrote the same thing, and only then', async () => {
    let meets = 2
    const error = (): Error => Object.assign(new Error('WriteConflict'), { code: 112, errorLabels: ['TransientTransactionError'] })
    const run = vi.fn(async ({ req, payload }: any) => {
      await payload.create({ collection: 'people', data: { email: 'a@example.com' }, req, overrideAccess: true })
      if (meets-- > 0) throw error()
      if (meets < -1) throw new Error('No')
    })
    const site = await createSite({ submissions: { rateLimit: false }, followUps: { actions: [{ name: 'own', label: 'x', transaction: true, run }] } }, { mongo: 'fake-replica', collections: [{ slug: 'people', fields: [{ name: 'email', type: 'text' }] }] })
    const { id } = await site.createForm({ followUps: [{ id: 'f', type: 'action', action: 'own' }] })
    await site.submit(id, { answers })
    expect(run).toHaveBeenCalledTimes(3)
    expect(await all(site, 'form-deliveries')).toMatchObject([{ status: 'sent', attempts: 1 }])
    expect(await all(site, 'people')).toHaveLength(1)
    await site.submit(id, { answers })
    expect(run).toHaveBeenCalledTimes(4)
    expect(await all(site, 'people')).toHaveLength(1)
  })
})
