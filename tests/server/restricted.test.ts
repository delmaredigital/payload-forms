import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as payloads from 'payload'
import type { PayloadRequest } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { FormAction, FormDefinition } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'name', type: 'shortText', label: 'Name' },
  { id: 'health', type: 'shortText', label: 'Health', restricted: true },
  { id: 'income', type: 'number', label: 'Income', restricted: true },
  { id: 'cv', type: 'file', label: 'CV' },
  { id: 'scan', type: 'file', label: 'Scan', restricted: true },
] }] }
const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
const run = vi.fn<FormAction['run']>()
const mail = vi.fn()
const rule = vi.fn(({ req }: { req: { user?: unknown } }) => (req.user as { email?: string } | null)?.email === 'lead@example.com')

describe.each([['as they are', undefined], ['encrypted', true]])('restricted answers, stored %s', (_, encrypt) => {
  let site: Site
  let form: number | string
  let response: string
  let lead: string
  beforeAll(async () => {
    site = await createSite({
      uploads: { staticDir: mkdtempSync(join(tmpdir(), 'form-files-')) }, responses: { encrypt }, access: { readRestricted: rule },
      followUps: { actions: [{ name: 'custom', label: 'Custom', run }] },
    })
    site.payload.sendEmail = mail
    const data = { email: 'lead@example.com', password: 'test-password' }
    await site.payload.create({ collection: 'users', data, overrideAccess: true } as never)
    lead = (await site.payload.login({ collection: 'users', data } as never) as { token: string }).token
    form = (await site.createForm({ definition, followUps: [
      { id: 'a', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'From {{name}}: {{health}}', message: '{{answers}}' }, { id: 'b', type: 'action', action: 'custom' },
    ] })).id
    const file = async (question: string) => (await site.request('POST', `/forms/${form}/files?${new URLSearchParams({ question, ending: 'pdf', version: '1' })}`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream' } })).body.file
    const answer = (id: string) => [{ id, name: 'My file.pdf', size: 1, type: '' }]
    const answers = { name: 'Ada', health: 'Asthma', income: 52_100, cv: answer(await file('cv')), scan: answer(await file('scan')) }
    expect((await site.submit(form, { answers })).body).toEqual({ ok: true })
    response = (await site.request('GET', '/form-responses', undefined, { as: lead })).body.docs[0].id
  }, 30_000)
  const as = (token: string) => ({
    get: async (path: string) => (await site.request('GET', path, undefined, { as: token })),
    text: async (path: string) => (await site.text(path, token)),
  })

  it('reach only those who may see them, and the others are told', async () => {
    const all = (await as(lead).get(`/form-responses/${response}`)).body
    expect(all.answers).toMatchObject({ name: 'Ada', health: 'Asthma', income: 52_100, scan: [{ name: 'My file.pdf' }] })
    expect(all.withheld ?? null).toBeNull()
    for (const path of [`/form-responses/${response}`, `/form-responses?where[id][equals]=${response}`, '/form-deliveries?depth=2', '/form-files?depth=2']) {
      const { status, body } = await as(site.tokens.editor).get(path)
      expect(status).toBe(200)
      expect(JSON.stringify(body)).toContain('Ada')
      expect(JSON.stringify(body)).not.toMatch(/Asthma|52100/)
      const doc = body.answers ? body : body.docs[0].answers ? body.docs[0] : body.docs[0].response
      expect(Object.keys(doc.answers).sort()).toEqual(['cv', 'name'])
      expect(doc.withheld).toEqual(['health', 'income', 'scan'])
    }
    // Asking for nothing but the answers changes nothing.
    for (const select of ['select[answers]=true', 'select[restricted]=false', 'select[answers]=true&select[withheld]=true']) {
      for (const path of [`/form-responses/${response}?${select}`, `/form-responses?${select}`]) {
        const { body } = await as(site.tokens.editor).get(path)
        expect(Object.keys((body.docs?.[0] ?? body).answers).sort()).toEqual(['cv', 'name'])
      }
    }
    expect((await as(lead).get(`/form-responses/${response}?select[answers]=true`)).body.answers).toHaveProperty('health')
  })

  it('are still there after someone who can’t see them changed the response', async () => {
    const change = await site.request('PATCH', `/form-responses/${response}`, { status: 'done', note: 'Called', answers: { name: 'Eve' }, restricted: [], withheld: [] }, { as: site.tokens.editor })
    expect(change.status).toBe(200)
    expect(JSON.stringify(change.body)).not.toMatch(/Asthma|52100/)
    expect((await as(lead).get(`/form-responses/${response}`)).body).toMatchObject({ status: 'done', note: 'Called', answers: { name: 'Ada', health: 'Asthma', income: 52_100 } })
    expect((await as(site.tokens.editor).get(`/form-responses/${response}`)).body.answers).not.toHaveProperty('health')
  })

  it('can’t be guessed with a filter, or read from an order', async () => {
    for (const path of ['/form-responses?where[answers.health][equals]=Asthma', '/form-deliveries?where[response.answers.health][equals]=Asthma', '/form-files?where[response.answers.income][greater_than]=50000', '/form-responses?sort=answers.income', '/form-responses?where[answers][exists]=true']) {
      const { status, body } = await as(site.tokens.editor).get(path)
      expect([path, status]).toEqual([path, 400])
      expect(body.docs).toBeUndefined()
    }
    const found = (text: string) => as(site.tokens.editor).get(`/form-responses?where[search][like]=${text}`).then(({ body }) => body.totalDocs)
    expect(await found('Asthma')).toBe(0)
    if (!encrypt) expect(await found('Ada')).toBe(1)
  })

  it('come out no other way either', async () => {
    const editor = site.tokens.editor
    const where = 'where[answers.health][equals]=Asthma'
    // Each of these would say whether a guess was right.
    for (const [method, path] of [['GET', `/form-responses/count?${where}`], ['PATCH', `/form-responses?${where}`], ['DELETE', `/form-responses?${where}`]] as const) {
      const { status, body } = await site.request(method, path, method === 'PATCH' ? { note: 'x' } : undefined, { as: editor })
      expect([method, status]).toEqual([method, 400])
      expect(JSON.stringify(body)).not.toMatch(/Asthma.*Asthma|52100/)
    }
    expect((await as(lead).get(`/form-responses/${response}`)).body.note ?? '').not.toBe('x')
    expect((await site.request('POST', `/form-responses/${response}/duplicate`, {}, { as: editor })).status).toBe(403)
    for (const body of [await site.request('PATCH', `/form-responses?where[id][equals]=${response}`, { note: 'Bulk' }, { as: editor }), await site.request('PATCH', `/form-responses/${response}?select[answers]=true`, { note: 'One' }, { as: editor })]) {
      expect(body.status).toBe(200)
      expect(JSON.stringify(body)).toContain('Ada')
      expect(JSON.stringify(body)).not.toMatch(/Asthma|52100/)
    }
  })

  it('stay out of GraphQL', async () => {
    // It comes with @payloadcms/next.
    const near = createRequire(createRequire(process.env.PAYLOAD_MAJOR === '4' ? new URL('../../compat/payload-4/package.json', import.meta.url) : import.meta.url).resolve('@payloadcms/next/routes'))
    const [{ configToSchema }, { graphql }] = await Promise.all([import(near.resolve('@payloadcms/graphql')), import(near.resolve('graphql'))])
    const { schema } = configToSchema(site.config)
    const ask = async (email: string, source: string) => {
      const { docs: [user] } = await site.payload.find({ collection: 'users', where: { email: { equals: email } }, overrideAccess: true } as never) as any
      // Payload 4 only has the second, and takes `payload` with the rest. Payload 3 has one by that name for something else.
      const { createPayloadRequest, createLocalReq = createPayloadRequest } = payloads as unknown as Record<string, (options: object, payload: unknown) => Promise<PayloadRequest>>
      const req = await createLocalReq!({ user: { ...user, collection: 'users' }, payload: site.payload }, site.payload)
      return JSON.stringify(await graphql({ schema, source, contextValue: { req, headers: {} } }))
    }
    const all = '{ FormResponses { docs { answers } } FormDeliveries { docs { response { answers withheld } } } }'
    expect(await ask('lead@example.com', all)).toContain('Asthma')
    const seen = await ask('users@example.com', all)
    expect(seen).toContain('Ada')
    expect(seen).toContain('withheld')
    expect(seen).not.toMatch(/Asthma|52100/)
    expect(await ask('users@example.com', '{ FormResponses(where: { answers: { like: "Asthma" } }) { totalDocs } }')).not.toContain('totalDocs":1')
  })

  it('count from the moment a question is restricted, also for someone who still has the form of before', async () => {
    const question = (restricted?: true) => ({ pages: [{ id: 'p', questions: [{ id: 'cv', type: 'file', label: 'CV', restricted }, { id: 'health', type: 'shortText', label: 'Health', restricted }] }] })
    const { id } = await site.createForm({ definition: question(), followUps: [{ id: 'a', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'S', message: '{{answers}}' }] })
    const upload = async () => (await site.request('POST', `/forms/${id}/files?question=cv&ending=pdf&version=1`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream' } })).body.file
    const before = await upload()
    await site.payload.update({ collection: 'forms', id, data: { definition: question(true), _status: 'published' }, overrideAccess: true } as never)
    const after = await upload()
    for (const file of [before, after]) expect((await site.submit(id, { version: 1, answers: { health: 'Asthma', cv: [{ id: file, name: 'My file.pdf', size: 1, type: '' }] } })).body).toEqual({ ok: true })
    expect(JSON.stringify(mail.mock.calls.slice(-2))).not.toContain('Asthma')
    const mine = (await as(site.tokens.editor).get(`/form-responses?where[form][equals]=${id}`)).body.docs
    expect(mine.map(({ answers }: any) => answers)).toEqual([{}, {}])
    expect((await as(site.tokens.editor).get(`/form-files?where[form][equals]=${id}`)).body.totalDocs).toBe(0)
    expect((await as(lead).get(`/form-files?where[form][equals]=${id}`)).body.totalDocs).toBe(2)
  })

  it('don’t give away in an email that they were left empty', async () => {
    const { id } = await site.createForm({ definition, followUps: [{ id: 'a', type: 'email', to: { addresses: ['team@example.com'] }, subject: '{{health}}', message: '{{answers}}' }] })
    await site.submit(id, { answers: { name: 'Ada' } })
    expect(mail.mock.calls.at(-1)![0]).toMatchObject({ subject: '•••', text: expect.stringContaining('Health\n•••') })
  })

  it('are left out of exports', async () => {
    const { body } = await as(site.tokens.editor).text(`/forms/${form}/export`)
    expect(body.split('\r\n')[1]).toMatch(/,Ada,Restricted,Restricted,My file\.pdf,Restricted,/)
    expect((await as(lead).text(`/forms/${form}/export`)).body).toMatch(/,Ada,Asthma,52100,/)
  })

  it('include the files', async () => {
    const { answers } = (await as(lead).get(`/form-responses/${response}`)).body
    const [open, shut] = [answers.cv[0].id, answers.scan[0].id]
    expect((await as(site.tokens.editor).text(`/form-files/${open}/open`)).status).toBe(302)
    expect((await as(site.tokens.editor).text(`/form-files/${shut}/open`)).status).toBe(404)
    expect((await as(site.tokens.editor).get('/form-files')).body.totalDocs).toBe(1)
    const redirect = await as(lead).text(`/form-files/${shut}/open`)
    const path = new URL(redirect.headers.get('location')!, 'http://localhost:3000').pathname.replace(/^\/api/, '')
    expect((await as(lead).text(path)).status).toBe(200)
    expect((await as(site.tokens.editor).text(path)).status).toBeGreaterThanOrEqual(400)
  })

  it('are never written into emails, and actions know what is restricted', async () => {
    const [sent] = mail.mock.calls.find(([{ subject }]) => subject.startsWith('From'))!
    expect(sent.subject).toBe('From Ada: •••')
    expect(sent.text + sent.html).not.toMatch(/Asthma|52100/)
    const { response: given } = run.mock.calls.at(-1)![0]
    expect(given.answers).toMatchObject({ health: 'Asthma' })
    expect(given.questions.map(({ id, restricted }) => [id, restricted])).toEqual([['name', undefined], ['health', true], ['income', true], ['cv', undefined], ['scan', true]])
  })

  it('stay closed when the rule fails, and it is asked once per request', async () => {
    rule.mockClear()
    await as(site.tokens.editor).get('/form-responses')
    expect(rule).toHaveBeenCalledTimes(1)
    rule.mockImplementationOnce(() => { throw new Error('Oh no') })
    expect((await as(lead).get(`/form-responses/${response}`)).body.answers).not.toHaveProperty('health')
  })
})

describe('without a rule for restricted answers', () => {
  it('nobody can restrict a question, and nobody sees what was restricted before', async () => {
    const site = await createSite()
    const one: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }] }] }
    await expect(site.createForm({ definition: { pages: [{ id: 'p', questions: [{ ...one.pages[0]!.questions[0]!, restricted: true }] }] } })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('access.readRestricted') }] } })
    const form = await site.createForm({ definition: one })
    await site.submit(form.id, { answers: { name: 'Ada' } })
    const all = async () => (await site.request('GET', '/form-responses', undefined, { as: site.tokens.editor })).body.docs[0]
    expect((await all()).answers).toEqual({ name: 'Ada' })
    await site.payload.db.updateOne({ collection: 'form-responses', id: (await all()).id, data: { restricted: ['name'] } } as never)
    expect(await all()).toMatchObject({ answers: {}, withheld: ['name'] })
    expect((await site.request('GET', '/form-responses?where[answers.name][equals]=Ada', undefined, { as: site.tokens.editor })).status).toBe(400)
  })
  it('refuses an email that would answer to a restricted address', async () => {
    const site = await createSite({ access: { readRestricted: () => true } })
    const definition: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'mail', type: 'email', label: 'Email', restricted: true }] }] }
    await expect(site.createForm({ definition, followUps: [{ id: 'a', type: 'email', to: { addresses: ['a@example.com'] }, subject: 'S', message: 'M', replyTo: 'mail' }] })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('replies can’t go to') }] } })
  })
})
