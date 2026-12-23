import type { CollectionConfig } from 'payload'
import { beforeEach, expect, test, vi } from 'vitest'
import type { FormsPluginOptions } from '../../src/index.js'
import { canHaveTransactions, createSite, databaseName, key, type Site } from './fixture.js'

const it = test.skipIf(!canHaveTransactions)

const leads: CollectionConfig = { slug: 'leads', fields: [{ name: 'email', type: 'email', unique: true, required: true }, { name: 'response', type: 'text' }] }
type Save = NonNullable<NonNullable<FormsPluginOptions['submissions']>['save']>
const save = vi.fn<Save>()
const store: Save = async ({ req, response }) => { await req.payload.create({ collection: 'leads', data: { email: response.answers.email, response: String(response.id) }, req, overrideAccess: true } as never) }
beforeEach(() => { save.mockReset() })
const all = async (site: Site, collection: string) => (await site.payload.find({ collection, depth: 0, showHiddenFields: true, overrideAccess: true } as never)).docs as any[]
const open = (options: FormsPluginOptions = {}) => createSite({ submissions: { save }, ...options }, { transactions: true, collections: [leads] })
const send = (site: Site, id: unknown, email: string, more = {}) => site.submit(id, { answers: { email }, ...more })

it('stores the response and the record, or neither', async () => {
  const site = await open()
  const { id } = await site.createForm({ followUps: [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: '{{answers}}' }] })
  save.mockImplementation(store)
  const same = key()
  expect(await send(site, id, 'a@example.com', { key: same, locale: 'en' })).toMatchObject({ status: 200, body: { ok: true } })
  // Sent again because the reply got lost: once is enough.
  expect(await send(site, id, 'a@example.com', { key: same, locale: 'en' })).toMatchObject({ status: 200, body: { ok: true } })
  expect(save).toHaveBeenCalledTimes(1)
  const [response] = await all(site, 'form-responses')
  expect(await all(site, 'leads')).toMatchObject([{ email: 'a@example.com', response: String(response.id) }])
  expect(response).toMatchObject({ state: null, answers: { email: 'a@example.com' } })
  expect(save.mock.calls[0]![0]).toMatchObject({ form: { title: 'Sign up' }, response: { answers: { email: 'a@example.com' }, locale: 'en' } })

  // The record can't be stored, so the visitor has to be told that nothing was.
  expect(await send(site, id, 'a@example.com')).toMatchObject({ status: 503, body: { ok: false, error: 'unavailable' } })
  // Stored first, and then something else fails.
  save.mockImplementation(async (args) => { await store(args); throw new Error('no') })
  const again = key()
  expect(await send(site, id, 'b@example.com', { key: again })).toMatchObject({ status: 503 })
  expect([(await all(site, 'form-responses')).length, (await all(site, 'leads')).length, (await all(site, 'form-deliveries')).length]).toEqual([1, 1, 1])
  // The next try is a normal one.
  save.mockImplementation(store)
  expect(await send(site, id, 'b@example.com', { key: again })).toMatchObject({ status: 200 })
  expect((await all(site, 'leads')).map(({ email }) => email).sort()).toEqual(['a@example.com', 'b@example.com'])
})

it('never says it worked when the site hides an error that undid everything', async () => {
  const site = await open()
  const { id } = await site.createForm()
  save.mockImplementation(store)
  await send(site, id, 'a@example.com')
  save.mockImplementation(async (args) => { try { await store(args) } catch { /* Seems harmless. */ } })
  expect(await send(site, id, 'a@example.com')).toMatchObject({ status: 503 })
  expect(await all(site, 'form-responses')).toHaveLength(1)
})

/** Every way we know to undo a transaction without `save` failing. */
const quiet: [string, Save][] = [
  ['a change to several that reports its errors', async ({ req, response }) => { await req.payload.update({ collection: 'leads', where: { email: { not_equals: 'taken@example.com' } }, data: { email: 'taken@example.com', response: String(response.id) }, req, overrideAccess: true } as never) }],
  ['only the id of the transaction', async ({ req, response }) => { await req.payload.create({ collection: 'leads', data: { email: 'taken@example.com', response: String(response.id) }, req: { transactionID: req.transactionID }, overrideAccess: true } as never).catch(() => {}) }],
  ['something else after a failure', async ({ req, response }) => {
    await req.payload.create({ collection: 'leads', data: { email: 'taken@example.com' }, req, overrideAccess: true } as never).catch(() => {})
    await req.payload.create({ collection: 'leads', data: { email: response.answers.email, response: 'alone' }, req, overrideAccess: true } as never)
  }],
  ['something else after a failure, which fails too', async ({ req }) => {
    await req.payload.create({ collection: 'leads', data: { email: 'taken@example.com' }, req, overrideAccess: true } as never).catch(() => {})
    await req.payload.update({ collection: 'leads', where: { email: { equals: 'taken@example.com' } }, data: { response: 'alone' }, req, overrideAccess: true } as never).catch(() => {})
  }],
  ['the database itself', async ({ req }) => { await req.payload.db.create({ collection: 'leads', data: { email: 'taken@example.com' }, req }).catch(() => {}) }],
]
it.each(quiet)('stores both or neither, whatever `save` leaves unnoticed: %s', async (name, wrong) => {
  const site = await open()
  const { id } = await site.createForm()
  for (const email of ['taken@example.com', 'other@example.com']) await site.payload.create({ collection: 'leads', data: { email }, overrideAccess: true } as never)
  save.mockImplementation(wrong)
  const { status } = await send(site, id, 'a@example.com')
  // SQLite goes on after an error of its own, so there the response is stored.
  const goesOn = databaseName === 'sqlite' && (name === 'the database itself' || name.startsWith('a change to several'))
  expect(status).toBe(goesOn ? 200 : 503)
  expect(await all(site, 'form-responses')).toHaveLength(goesOn ? 1 : 0)
  expect((await all(site, 'leads')).map(({ email, response }) => [email, response ?? null]).sort()).toEqual([['other@example.com', null], ['taken@example.com', null]])
  save.mockImplementation(store)
  expect(await send(site, id, 'b@example.com')).toMatchObject({ status: 200 })
})

it('may say what is wrong after it caught an error', async () => {
  const site = await open()
  const { id } = await site.createForm()
  await site.payload.create({ collection: 'leads', data: { email: 'a@example.com' }, overrideAccess: true } as never)
  save.mockImplementation(async (args) => { try { await store(args) } catch { return { email: { code: 'taken' } } } })
  expect(await send(site, id, 'a@example.com')).toMatchObject({ status: 422, body: { answers: { email: { code: 'taken' } } } })
  expect(await all(site, 'form-responses')).toHaveLength(0)
})

it('hands on a request that works like any other', async () => {
  const site = await open()
  const { id } = await site.createForm()
  save.mockImplementation(async ({ req }) => {
    req.context.seen = [req.headers.get('content-type'), req.method, typeof req.payload.find, req.t('general:save')]
    expect(req.context.seen).toEqual([expect.stringContaining('json'), 'POST', 'function', expect.any(String)])
  })
  expect(await send(site, id, 'a@example.com')).toMatchObject({ status: 200 })
})

it('shows what is wrong at the question, and gives the place back', async () => {
  const site = await open()
  const { id } = await site.createForm({ definition: { places: { max: 1 }, pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email' }] }] } })
  save.mockImplementation(async (args) => { await store(args); return { email: { code: 'taken' } } })
  const same = key()
  expect(await send(site, id, 'a@example.com', { key: same })).toMatchObject({ status: 422, body: { ok: false, error: 'invalidAnswers', answers: { email: { code: 'taken' } } } })
  expect([await all(site, 'form-responses'), await all(site, 'leads')]).toEqual([[], []])
  save.mockImplementation(store)
  expect(await send(site, id, 'b@example.com', { key: same })).toMatchObject({ status: 200 })
  expect(save.mock.lastCall![0].response.booking).toBe('confirmed')
  expect(await send(site, id, 'c@example.com')).toMatchObject({ body: { ok: false, error: 'full' } })
  expect(save).toHaveBeenCalledTimes(2)
})

it('gives extensions their settings, and asks them first', async () => {
  const order: unknown[] = []
  const site = await open({ extensions: [{ name: 'crm', save: ({ settings }) => { order.push(settings) } }] })
  save.mockImplementation(() => { order.push('site') })
  const { id } = await site.createForm({ extensions: { crm: { list: 'new' } } })
  await send(site, id, 'a@example.com')
  expect(order).toEqual([{ list: 'new' }, 'site'])
})

it('names an extension’s own errors like its other ones', async () => {
  const site = await open({ extensions: [{ name: 'crm', save: () => ({ email: { code: 'known' }, diet: { code: 'required' } }) }] })
  const { id } = await site.createForm()
  expect(await send(site, id, 'a@example.com')).toMatchObject({ body: { answers: { email: { code: 'crm/known' }, diet: { code: 'required' } } } })
  expect(save).not.toHaveBeenCalled()
})

test.skipIf(databaseName === 'postgres' || (databaseName === 'mongoose' && canHaveTransactions))('says at the start when the database can’t do it', async () => {
  await expect(createSite({ submissions: { save } })).rejects.toThrow(/transactionOptions: {}`.* MongoDB, .*`replicaSet=/)
})
