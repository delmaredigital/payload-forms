import { beforeAll, expect, it } from 'vitest'
import { createSite, type Site } from './fixture.js'

let site: Site
beforeAll(async () => { site = await createSite() })
const stages = [{ id: 'talk', name: 'Interview' }, { id: 'hired', name: 'Hired', done: true }]
const responses = async (form: unknown) => (await site.payload.find({ collection: 'form-responses', where: { form: { equals: form } }, sort: 'createdAt', depth: 0, overrideAccess: true } as never)).docs as any[]

it('moves responses through the stages of their form, and keeps the status in step', async () => {
  const { id } = await site.createForm({ stages })
  await site.submit(id, { answers: { email: 'a@example.com' } })
  const [{ id: response }] = await responses(id)
  const change = async (data: object) => { const { status, body } = await site.request('PATCH', `/form-responses/${response}?depth=0`, data, { as: site.tokens.editor }); return status === 200 ? [body.doc.status, body.doc.stage ?? null] : status }
  expect(await change({ stage: 'talk' })).toEqual(['open', 'talk'])
  // The stage decides, whatever else is sent.
  expect(await change({ stage: 'hired', status: 'new' })).toEqual(['done', 'hired'])
  expect(await change({ note: 'Starts in May' })).toEqual(['done', 'hired'])
  expect(await change({ stage: 'gone' })).toBe(400)
  expect(await change({ status: 'new' })).toEqual(['new', null])
  expect(await change({ stage: 'talk' })).toEqual(['open', 'talk'])
  expect(await change({ stage: null })).toEqual(['open', null])
  expect(await change({ status: 'done', stage: null })).toEqual(['done', null])
})

it('goes by the published stages, and exports their names', async () => {
  const { id } = await site.createForm({ stages })
  for (const name of ['a', 'b', 'c']) await site.submit(id, { answers: { email: `${name}@example.com` } })
  const [first, second] = await responses(id)
  const draft = await site.request('PATCH', `/forms/${id}?draft=true`, { stages: [], _status: 'draft' }, { as: site.tokens.editor })
  expect(draft.status).toBe(200)
  const user = (await site.request('GET', '/users/me', undefined, { as: site.tokens.editor })).body.user.id
  expect((await site.request('PATCH', `/form-responses/${first.id}`, { stage: 'talk', assignee: user }, { as: site.tokens.editor })).status).toBe(200)
  expect((await site.request('PATCH', `/form-responses/${second.id}`, { stage: 'hired' }, { as: site.tokens.editor })).status).toBe(200)
  const lines = async (query = '') => (await site.text(`/forms/${id}/export${query}`, site.tokens.editor)).body.trim().split('\r\n').slice(1)
  expect((await lines()).map((line) => line.split(',')[2])).toEqual(['Interview', 'Hired', 'New'])
  expect(await lines('?stage=talk')).toHaveLength(1)
  expect(await lines('?status=done')).toHaveLength(1)
  expect(await lines(`?assignee=${user}`)).toHaveLength(1)
  expect(await lines('?assignee=none')).toHaveLength(2)
})

it.each([[[{ id: 'a', name: '' }]], [[{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }]], [[{ id: 'a b', name: 'A' }]], [{}], [[{ id: 'a', name: 'A', color: 'red' }]]])('refuses stages that make no sense: %j', async (wrong) => {
  await expect(site.createForm({ stages: wrong })).rejects.toThrow()
})

it('lets no visitor say anything about it', async () => {
  const { id } = await site.createForm({ stages })
  await site.submit(id, { answers: { email: 'a@example.com' }, status: 'done', stage: 'hired', assignee: 1 })
  const [{ status, stage, assignee }] = await responses(id)
  expect([status, stage ?? null, assignee ?? null]).toEqual(['new', null, null])
  expect(JSON.stringify((await site.request('GET', `/forms/${id}/live`)).body)).not.toContain('Interview')
})

it('keeps responses in step when the form changes what a stage means', async () => {
  const { id } = await site.createForm({ stages })
  for (const name of ['a', 'b']) await site.submit(id, { answers: { email: `${name}@example.com` } })
  const [first, second] = await responses(id)
  const change = async (one: any, data: object) => (await site.request('PATCH', `/form-responses/${one.id}?depth=0`, data, { as: site.tokens.editor })).body.doc
  await change(first, { stage: 'talk' })
  await change(second, { stage: 'hired' })
  const publish = async (next: object[]) => expect((await site.request('PATCH', `/forms/${id}`, { stages: next, _status: 'published' }, { as: site.tokens.editor })).status).toBe(200)
  await publish([{ id: 'talk', name: 'Interview', done: true }, { id: 'hired', name: 'Hired' }])
  expect((await responses(id)).map(({ status, stage }) => [status, stage])).toEqual([['done', 'talk'], ['open', 'hired']])
  // What the inbox sends for a stage that finishes, on one that is there already.
  expect(await change(first, { stage: 'talk', status: 'done' })).toMatchObject({ stage: 'talk', status: 'done' })
  await publish([])
  expect(await change(first, { status: 'done', stage: null })).toMatchObject({ stage: null, status: 'done' })
  expect(await change(second, { note: 'Still here' })).toMatchObject({ stage: 'hired', status: 'open' })
})

it('assigns only to people the user can see, and doesn’t say who else there is', async () => {
  const own = await createSite({}, { plugins: [(config) => ({ ...config, collections: config.collections!.map((one) => (one.slug === 'users' ? { ...one, access: { read: ({ req }) => (req.user ? { id: { equals: req.user.id } } : false) } } : one)) })] })
  const other = await own.payload.create({ collection: 'users', data: { email: 'other@example.com', password: 'test-password' }, overrideAccess: true } as never) as { id: number }
  const { id } = await own.createForm()
  await own.submit(id, { answers: { email: 'a@example.com' } })
  const { docs: [response] } = await own.payload.find({ collection: 'form-responses', overrideAccess: true } as never) as unknown as { docs: { id: number | string }[] }
  const assign = (assignee: unknown) => own.request('PATCH', `/form-responses/${response!.id}?depth=0`, { assignee }, { as: own.tokens.editor })
  const [unseen, missing] = [await assign(other.id), await assign(987_654)]
  expect([unseen.status, missing.status]).toEqual([400, 400])
  expect(unseen.body).toEqual(missing.body)
  const me = (await own.request('GET', '/users/me', undefined, { as: own.tokens.editor })).body.user.id
  expect((await assign(me)).status).toBe(200)
  expect((await assign(null)).status).toBe(200)
  // The site's own code knows what it does. What is there already may stay.
  await own.payload.update({ collection: 'form-responses', id: response!.id, data: { assignee: other.id }, overrideAccess: true } as never)
  expect((await own.request('PATCH', `/form-responses/${response!.id}`, { note: 'Hello' }, { as: own.tokens.editor })).status).toBe(200)
})

it('refuses to export for someone who can’t be', async () => {
  const { id } = await site.createForm({ stages })
  expect((await site.text(`/forms/${id}/export?assignee=abc!`, site.tokens.editor)).status).toBe(400)
})
