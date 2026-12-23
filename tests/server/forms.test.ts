import * as payloadModule from 'payload'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { formsPlugin, getLiveForm, type FormsPluginOptions } from '../../src/index.js'
import { createSite, definition, key, relabeled, type Site } from './fixture.js'

let site: Site
const verify = vi.fn<NonNullable<NonNullable<FormsPluginOptions['submissions']>['verify']>>(() => true)
beforeAll(async () => {
  site = await createSite({
    submissions: { rateLimit: { max: 3 }, verify, maxBodyBytes: 2_000 },
    access: { respond: ({ form }) => form.title !== 'Members only' },
  })
})
afterEach(() => {
  vi.useRealTimers()
  verify.mockReset().mockReturnValue(true)
})

const good = { answers: { email: 'ada@example.com' } }
const all = (collection: string, form: unknown): Promise<{ docs: any[] }> =>
  site.payload.find({ collection, where: { form: { equals: form } }, sort: 'id', depth: 0, overrideAccess: true } as never) as never
const update = (id: unknown, data: Record<string, unknown>, draft = false) =>
  site.payload.update({ collection: 'forms', id, data, draft, overrideAccess: true } as never)

describe('publishing', () => {
  it('saves a half-built draft, but refuses to publish it', async () => {
    const unfinished = { pages: [{ id: 'p1', questions: [{ id: 'a', type: 'radio', label: '' }] }] }
    const draft = await site.request('POST', '/forms?draft=true', { title: 'Draft', definition: unfinished, _status: 'draft' }, { as: site.tokens.editor })
    expect(draft.status).toBe(201)
    const id = draft.body.doc.id
    const publish = await site.request('PATCH', `/forms/${id}`, { _status: 'published' }, { as: site.tokens.editor })
    expect(publish.status).toBe(400)
    expect(JSON.stringify(publish.body)).toContain('needs at least one choice')
    expect((await all('form-versions', id)).docs).toEqual([])
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(404)
  })

  it('keeps each published version, and only when something changed', async () => {
    const { id } = await site.createForm()
    await update(id, { title: 'New staff name', _status: 'published' })
    expect((await all('form-versions', id)).docs).toHaveLength(1)
    await update(id, { definition: relabeled('Draft label'), _status: 'draft' }, true)
    expect((await site.request('GET', `/forms/${id}/live`)).body).toEqual({ id, version: 1, definition, insights: true })
    await update(id, { definition: relabeled('Your email'), _status: 'published' })
    expect((await all('form-versions', id)).docs.map((doc) => [doc.number, doc.definition])).toEqual([[1, definition], [2, relabeled('Your email')]])
    expect(await getLiveForm(site.payload, id)).toEqual({ id, version: 2, definition: relabeled('Your email'), insights: true })
    await update(id, { _status: 'draft' })
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(404)
    expect(await getLiveForm(site.payload, id)).toBeNull()
  })

  it('refuses a save that started from an older version, whichever way it was changed', async () => {
    const { id } = await site.createForm()
    const editor = { as: site.tokens.editor }
    const patch = (seen: string, title: string, query = 'draft=true&builder=true') => site.request('PATCH', `/forms/${id}?${query}&seen=${encodeURIComponent(seen)}`, { title }, editor)
    const start = (await site.request('GET', `/forms/${id}?draft=true`, undefined, editor)).body.updatedAt
    const mine = await patch(start, 'Mine')
    expect(mine.status).toBe(200)
    expect(mine.body.doc.updatedAt).not.toBe(start)
    expect(await patch(start, 'Theirs')).toMatchObject({ status: 409 })
    expect((await patch(start, 'Theirs', 'draft=false')).status).toBe(409)
    const again = await patch(mine.body.doc.updatedAt, 'Mine again')
    expect(again.status).toBe(200)
    expect((await site.request('GET', `/forms/${id}?draft=true`, undefined, editor)).body.title).toBe('Mine again')
    // Saves that don't say where they started keep working.
    expect((await site.request('PATCH', `/forms/${id}`, { title: 'From a script' }, editor)).status).toBe(200)
  })

  it('lets one of two saves through that start from the same version, and the next one after a mistake', async () => {
    const { id } = await site.createForm()
    const editor = { as: site.tokens.editor }
    const patch = (seen: string, data: object, query = 'draft=true&builder=true') => site.request('PATCH', `/forms/${id}?${query}&seen=${encodeURIComponent(seen)}`, data, editor)
    const seen = async () => (await site.request('GET', `/forms/${id}?draft=true`, undefined, editor)).body.updatedAt as string
    const start = await seen()
    const both = await Promise.all([patch(start, { title: 'Mine' }), patch(start, { title: 'Theirs' })])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    const now = await seen()
    expect((await patch(now, { definition: { pages: [] }, _status: 'published' }, 'draft=false')).status).toBe(400)
    expect((await patch(now, { title: 'Fixed' })).status).toBe(200)
  })

  it('keeps a version also when the caller asks for few fields', async () => {
    const { id } = await site.createForm()
    await site.payload.update({ collection: 'forms', id, data: { definition: relabeled('Your email'), _status: 'published' }, select: { title: true }, overrideAccess: true } as never)
    expect((await all('form-versions', id)).docs).toHaveLength(2)
    // Payload would delete old versions people saved themselves.
    expect(site.payload.collections['forms' as never]!.config.versions).toMatchObject({ maxPerDoc: 0 })
  })

  it('thins out what the builder saves by itself, and nothing else', async () => {
    const { id } = await site.createForm()
    const titles = async () => (await site.payload.findVersions({ collection: 'forms', where: { parent: { equals: id } }, sort: '-createdAt', limit: 20, overrideAccess: true } as never)).docs.map((doc: any) => doc.version.title)
    const save = (title: string, query = 'draft=true&builder=true') => site.request('PATCH', `/forms/${id}?${query}`, { title, _status: 'draft' }, { as: site.tokens.editor })
    const [first] = await titles()
    for (const title of ['a', 'ab', 'abc']) expect((await save(title)).status).toBe(200)
    expect(await titles()).toEqual(['abc', first])
    await save('By hand', 'draft=true')
    for (const title of ['b', 'bc']) await save(title)
    expect(await titles()).toEqual(['bc', 'By hand', 'abc', first])
    // What the form was like before a break stays.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 })
    try {
      for (const title of ['after lunch', 'x', 'xy', 'xyz']) { await save(title); vi.setSystemTime(Date.now() + 1000) }
    } finally { vi.useRealTimers() }
    expect(await titles()).toEqual(['xyz', 'after lunch', 'bc', 'By hand', 'abc', first])
  })

  it('repairs a publish that stopped halfway', async () => {
    const { id } = await site.createForm()
    const { docs } = await all('form-versions', id)
    await site.payload.delete({ collection: 'form-versions', id: docs[0].id, overrideAccess: true } as never)
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(404)
    await update(id, { _status: 'published' })
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(200)
  })
})

describe('sending a response', () => {
  it('stores checked answers with the version they belong to', async () => {
    const { id } = await site.createForm()
    const result = await site.submit(id, { locale: 'de-AT', answers: { email: ' ada@example.com ', diet: 'none', detail: 'hidden', admin: true } })
    expect(result).toMatchObject({ status: 200, body: { ok: true } })
    const { docs } = await all('form-responses', id)
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({ answers: { email: 'ada@example.com', diet: 'none' }, locale: 'de-AT', version: (await all('form-versions', id)).docs[0].id })
    expect(docs[0].answers).not.toHaveProperty('detail')
    expect(docs[0].answers).not.toHaveProperty('admin')
  })

  it('names each wrong answer and stores nothing', async () => {
    const { id } = await site.createForm()
    const result = await site.submit(id, { answers: { email: 'nope', diet: 'other' } })
    expect(result).toMatchObject({ status: 422, body: { ok: false, error: 'invalidAnswers', answers: { email: { code: 'email' }, detail: { code: 'required' } } } })
    expect(verify).not.toHaveBeenCalled()
    expect((await all('form-responses', id)).docs).toEqual([])
  })

  it('stores one response when it is sent twice, in turn or at once', async () => {
    const { id } = await site.createForm()
    const same = { ...good, key: key() }
    expect((await site.submit(id, same)).status).toBe(200)
    verify.mockReturnValue(false) // A one-time token would fail the second time.
    expect((await site.submit(id, same)).status).toBe(200)
    verify.mockReturnValue(true)
    const racing = { ...good, key: key() }
    const results = await Promise.all(Array.from({ length: 6 }, () => site.submit(id, racing)))
    expect(results.map(({ status }) => status)).toEqual(Array(6).fill(200))
    expect((await all('form-responses', id)).docs).toHaveLength(2)
    // The same key on another form is another response.
    const other = await site.createForm()
    await site.submit(other.id, same)
    expect((await all('form-responses', other.id)).docs).toHaveLength(1)
  })

  it('accepts the version the visitor opened for an hour after a change', async () => {
    const { id } = await site.createForm()
    await update(id, { definition: relabeled('Your email'), _status: 'published' })
    expect((await site.submit(id, good)).status).toBe(200)
    const [first] = (await all('form-versions', id)).docs
    expect((await all('form-responses', id)).docs[0].version).toBe(first.id)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 })
    expect(await site.submit(id, good)).toMatchObject({ status: 409, body: { error: 'formChanged' } })
    expect((await site.submit(id, { ...good, version: 2 })).status).toBe(200)
    for (const version of [0, 3, -1]) expect((await site.submit(id, { ...good, version })).status).toBe(409)
  })

  it('stops when the form is closed, unpublished, missing or not for this visitor', async () => {
    const { id } = await site.createForm({ closesAt: new Date(Date.now() + 60_000).toISOString() })
    const sent = { ...good, key: key() }
    expect((await site.submit(id, sent)).status).toBe(200)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 })
    expect(await site.submit(id, good)).toMatchObject({ status: 410, body: { error: 'closed' } })
    expect((await site.submit(id, sent)).status).toBe(200) // Already stored: still a success.
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(410)
    vi.useRealTimers()
    const off = await site.createForm({ acceptingResponses: false })
    expect((await site.submit(off.id, good)).status).toBe(410)
    await update(off.id, { _status: 'draft' })
    expect((await site.submit(off.id, good)).status).toBe(404)
    const members = await site.createForm({ title: 'Members only' })
    expect((await site.submit(members.id, good)).status).toBe(403)
    expect((await site.request('GET', `/forms/${members.id}/live`)).status).toBe(403)
    for (const missing of ['999999', 'abc', '1e3', '-1', '99999999999999999999', '%27%20OR%201=1']) {
      expect([missing, (await site.submit(missing, good)).status]).toEqual([missing, 404])
    }
  })

  it('says yes to a bot that fills the hidden field, and stores nothing', async () => {
    const { id } = await site.createForm()
    expect((await site.submit(id, { ...good, trap: 'http://spam.example' })).body).toEqual({ ok: true })
    expect((await all('form-responses', id)).docs).toEqual([])
  })

  it('asks the spam check last, and refuses when it says no or breaks', async () => {
    const { id } = await site.createForm()
    verify.mockReturnValue(false)
    expect(await site.submit(id, { ...good, token: 'abc' })).toMatchObject({ status: 403, body: { error: 'verificationFailed' } })
    expect(verify.mock.calls[0]![0]).toMatchObject({ token: 'abc', answers: good.answers, form: { id, title: 'Sign up' } })
    verify.mockRejectedValue(new Error('offline'))
    expect((await site.submit(id, good)).status).toBe(503)
    expect((await all('form-responses', id)).docs).toEqual([])
  })

  it('limits each visitor per form', async () => {
    const { id } = await site.createForm()
    let fake = 0
    // The visitor can put anything first. The proxy adds the real address last.
    const from = (ip: string, form: unknown = id) => site.submit(form, good, { 'x-forwarded-for': `198.51.100.${++fake}, ${ip}` })
    const statuses = []
    for (let i = 0; i < 4; i++) statuses.push((await from('203.0.113.7')).status)
    expect(statuses).toEqual([200, 200, 200, 429])
    expect((await from('203.0.113.8')).status).toBe(200)
    // Another spelling of the same id is not another form.
    expect((await from('203.0.113.7', `0${id}`)).status).toBe(404)
  })

  it('looks past more than one proxy when told to', async () => {
    const behindTwo = await createSite({ submissions: { rateLimit: { max: 1, proxies: 2 } } })
    const { id } = await behindTwo.createForm()
    const from = (chain: string) => behindTwo.submit(id, good, { 'x-forwarded-for': chain })
    expect((await from('fake, 203.0.113.7, 10.0.0.1')).status).toBe(200)
    expect((await from('other, 203.0.113.7, 10.0.0.1')).status).toBe(429)
    expect((await from('203.0.113.8, 10.0.0.1')).status).toBe(200)
  })

  it.each([0, -1, 1.5, NaN])('refuses to start with %s proxies, which would switch the limit off', (proxies) => {
    expect(() => formsPlugin({ submissions: { rateLimit: { proxies } } })({} as never)).toThrow('must be 1 or more')
  })

  it('refuses requests it cannot read', async () => {
    const { id } = await site.createForm()
    const path = `/forms/${id}/submit`
    expect((await site.request('POST', path, undefined, { raw: '{oops' })).status).toBe(400)
    expect((await site.request('POST', path, undefined, { raw: 'null' })).status).toBe(400)
    expect((await site.request('POST', path)).status).toBe(400)
    expect((await site.request('POST', path, undefined, { raw: JSON.stringify({ version: 1, key: key(), ...good }), headers: { 'content-type': 'text/plain' } })).status).toBe(400)
    for (const bad of [{ key: 'short' }, { key: { equals: 'x' } }, { version: '1' }, { version: { in: [1] } }]) expect((await site.submit(id, { ...good, ...bad })).status).toBe(400)
    expect((await site.submit(id, { answers: { email: 'x'.repeat(3_000) } })).status).toBe(413)
    expect((await all('form-responses', id)).docs).toEqual([])
  })
})

describe('who may do what', () => {
  it('keeps visitors and customers out of everything but the two public routes', async () => {
    const { id } = await site.createForm()
    await site.submit(id, good)
    const response = (await all('form-responses', id)).docs[0].id
    const version = (await all('form-versions', id)).docs[0].id
    for (const as of [undefined, site.tokens.customer]) {
      for (const [method, path, body] of [
        ['GET', '/forms'], ['GET', `/forms/${id}`], ['GET', `/forms/versions?where[parent][equals]=${id}`], ['PATCH', `/forms/${id}`, { title: 'x' }], ['DELETE', `/forms/${id}`],
        ['POST', '/forms', { title: 'x', definition }], ['GET', '/form-versions'], ['GET', '/form-responses'], ['GET', `/form-responses/${response}`],
        ['POST', '/form-responses', { form: id, version, answers: {}, key: key() }], ['DELETE', `/form-responses/${response}`],
        ['PATCH', `/form-responses/${response}`, { status: 'done' }], ['GET', '/form-deliveries'], ['POST', '/form-deliveries', {}],
      ] as [string, string, unknown?][]) {
        expect([method, path, (await site.request(method, path, body, { as })).status]).toEqual([method, path, 403])
      }
    }
  })

  it('lets staff read responses, but never write one, change an answer or change history', async () => {
    const { id } = await site.createForm()
    await site.submit(id, good)
    const as = site.tokens.editor
    const response = (await all('form-responses', id)).docs[0].id
    const version = (await all('form-versions', id)).docs[0].id
    expect((await site.request('GET', `/form-responses/${response}`, undefined, { as })).status).toBe(200)
    expect((await site.request('POST', '/form-responses', { form: id, version, answers: {}, key: key() }, { as })).status).toBe(403)
    const other = (await site.createForm()).id
    await site.request('PATCH', `/form-responses/${response}`, { answers: {}, form: other, version: 999, summary: 'x', search: 'x' }, { as })
    expect((await all('form-responses', id)).docs[0]).toMatchObject({ id: response, version, answers: good.answers, summary: 'ada@example.com' })
    for (const [method, body] of [['POST', { form: id, response, followUp: {}, status: 'sent' }], ['PATCH', { status: 'sent' }], ['DELETE', undefined]] as const) {
      expect((await site.request(method, method === 'POST' ? '/form-deliveries' : '/form-deliveries/1', body, { as })).status).toBe(403)
    }
    expect((await site.request('PATCH', `/form-versions/${version}`, { definition: {} }, { as })).status).toBe(403)
    expect((await site.request('DELETE', `/form-versions/${version}`, undefined, { as })).status).toBe(403)
  })

  it('deletes a form only once its responses are gone', async () => {
    const { id } = await site.createForm()
    await site.submit(id, good)
    const as = site.tokens.editor
    const refused = await site.request('DELETE', `/forms/${id}`, undefined, { as })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.body)).toContain('This form has responses')
    await site.request('DELETE', `/form-responses/${(await all('form-responses', id)).docs[0].id}`, undefined, { as })
    expect((await site.request('DELETE', `/forms/${id}`, undefined, { as })).status).toBe(200)
    expect((await all('form-versions', id)).docs).toEqual([])
  })
})

it('runs on the Payload version and database this run asked for', async () => {
  // Only Payload 4 exports this helper.
  expect('hasDraftsEnabled' in payloadModule).toBe(process.env.PAYLOAD_MAJOR === '4')
  expect(site.payload.db.name).toBe(process.env.POSTGRES_URL ? 'postgres' : 'sqlite')
})

it('refuses a collection name that is taken, and can use others', async () => {
  await expect(createSite({ slugs: { forms: 'users' } })).rejects.toThrow('already a collection called "users"')
  const renamed = await createSite({ slugs: { forms: 'intake', versions: 'intake-versions', responses: 'intake-responses' } })
  const { id } = await renamed.payload.create({ collection: 'intake', data: { title: 'x', definition, _status: 'published' }, overrideAccess: true } as never) as { id: number }
  expect((await renamed.request('POST', `/intake/${id}/submit`, { version: 1, key: key(), ...good })).status).toBe(200)
})
