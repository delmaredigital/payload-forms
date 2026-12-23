import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import type { CollectionConfig, PayloadRequest, Where } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createRecord, deleteForms, getFormsInPage, getLiveForm, type FormDefinition, type FormInfo, type FormsPluginOptions } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

type Id = number | string
interface Member { email: string; tenants?: { tenant: Id | { id: Id }; lead?: boolean }[] }
const memberOf = (req: PayloadRequest, lead = false): Id[] => ((req.user as unknown as Member | null)?.tenants ?? []).filter((row) => !lead || row.lead).map(({ tenant }) => (typeof tenant === 'object' ? tenant.id : tenant))
const isOwner = (user: unknown) => (user as Member | null)?.email === 'users@example.com'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'email', type: 'email', label: 'Email', required: true },
  { id: 'health', type: 'shortText', label: 'Health', restricted: true },
  { id: 'cv', type: 'file', label: 'CV' },
  { id: 'scan', type: 'file', label: 'Scan', restricted: true },
] }] }
const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
const tenants: CollectionConfig = { slug: 'tenants', fields: [{ name: 'name', type: 'text' }, { name: 'from', type: 'text' }] }
const leads: CollectionConfig = { slug: 'leads', fields: [{ name: 'email', type: 'text' }] }
const lead = { name: 'lead', type: 'checkbox' as const }
const tenantField = { name: 'tenant', type: 'relationship' as const, relationTo: 'tenants' as never, required: true }

// Two ways to keep tenants apart: Payload's own plugin, which changes the collection after us, and a rule of the site.
const official = () => ({
  options: {} as FormsPluginOptions,
  site: { collections: [tenants, leads], plugins: [multiTenantPlugin({ collections: { forms: {}, leads: {} } as never, tenantsArrayField: { rowFields: [lead] }, userHasAccessToAllTenants: isOwner })] },
})
const byHand = () => ({
  options: {
    access: { manage: ({ req }) => (req.user?.collection !== 'users' ? false : isOwner(req.user) || { or: [{ tenant: { in: memberOf(req) } }] }) },
    overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, tenantField] }) },
  } as FormsPluginOptions,
  site: { collections: [tenants, { ...leads, fields: [...leads.fields, tenantField] }], plugins: [(config: any) => {
    const users = config.collections.find(({ slug }: CollectionConfig) => slug === 'users')
    users.fields.push({ name: 'tenants', type: 'array', saveToJWT: true, fields: [{ ...tenantField, required: false }, lead] })
    return config
  }] },
})

describe.each([['Payload’s multi-tenant plugin', official], ['a rule of the site', byHand]])('two tenants kept apart by %s', (_, setup) => {
  let site: Site
  let a: Id
  let b: Id
  let formA: Id
  let formB: Id
  // `both` leads B and is only a member of A.
  const people = {} as Record<'ann' | 'bob' | 'both', string>
  const mail = vi.fn()
  const seen: FormInfo[] = []
  const create = async (collection: string, data: object) => (await site.payload.create({ collection, data, overrideAccess: true } as never)) as unknown as { id: Id }
  const get = (path: string, as: string) => site.request('GET', path, undefined, { as })
  const list = async (collection: string, as: string) => { const { status, body } = await get(`/${collection}?limit=100&depth=0`, as); expect(status).toBe(200); return body.docs as any[] }
  const send = async (form: Id, name: string) => {
    const file = async (question: string) => (await site.request('POST', `/forms/${form}/files?${new URLSearchParams({ question, ending: 'pdf', version: '1' })}`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream' } })).body.file
    const answer = (id: string) => [{ id, name: 'My file.pdf', size: 1, type: '' }]
    expect((await site.submit(form, { answers: { email: `${name}@example.com`, health: `Health of ${name}`, cv: answer(await file('cv')), scan: answer(await file('scan')) } })).body).toEqual({ ok: true })
  }

  beforeAll(async () => {
    const { options, site: extra } = setup()
    site = await createSite({
      ...options, uploads: { staticDir: mkdtempSync(join(tmpdir(), 'form-files-')) }, submissions: { rateLimit: false },
      access: { ...options.access, readRestricted: ({ req }) => isOwner(req.user) || { tenant: { in: memberOf(req, true) } }, respond: ({ form }) => { seen.push(form); return true } },
      followUps: {
        from: async ({ payload, form }) => ((await payload.findByID({ collection: 'tenants' as never, id: form.doc.tenant, depth: 0, overrideAccess: true })) as { from?: string }).from ?? undefined,
        actions: [createRecord({ name: 'lead', label: 'Create a lead', collection: 'leads' as never, fields: [{ name: 'email', label: 'Email' }], data: (inputs, { form }) => ({ ...inputs, tenant: form.doc.tenant }) })],
      },
    }, extra as never)
    site.payload.sendEmail = mail
    a = (await create('tenants', { name: 'A', from: 'hello@a.example' })).id
    b = (await create('tenants', { name: 'B' })).id
    for (const [name, rows] of [['ann', [{ tenant: a, lead: true }]], ['bob', [{ tenant: b, lead: true }]], ['both', [{ tenant: a }, { tenant: b, lead: true }]]] as const) {
      const data = { email: `${name}@example.com`, password: 'test-password' }
      await create('users', { ...data, tenants: rows })
      people[name] = (await site.payload.login({ collection: 'users', data } as never) as { token: string }).token
    }
    const followUps = [{ id: 'mail', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: '{{email}}' }, { id: 'lead', type: 'action', action: 'lead', inputs: { email: 'email' } }]
    formA = (await site.createForm({ title: 'A', definition, tenant: a, followUps })).id
    formB = (await site.createForm({ title: 'B', definition, tenant: b, followUps })).id
    await send(formA, 'of-a')
    await send(formB, 'of-b')
  }, 60_000)

  it('shows each only what belongs to its own forms', async () => {
    for (const [who, forms] of [['ann', [formA]], ['bob', [formB]], ['both', [formA, formB]]] as const) {
      expect((await list('forms', people[who])).map(({ id }) => id).sort()).toEqual([...forms].sort())
      for (const [collection, each] of [['form-versions', 1], ['form-responses', 1], ['form-deliveries', 2]] as const) {
        expect((await list(collection, people[who])).map(({ form }) => form).sort()).toEqual(forms.flatMap((id) => Array(each).fill(id)).sort())
      }
    }
    expect(await list('form-responses', site.tokens.editor)).toHaveLength(2)
    for (const collection of ['forms', 'form-versions', 'form-responses', 'form-deliveries', 'form-files']) expect((await get(`/${collection}`, site.tokens.customer)).status).toBe(403)
  })

  it('lets nobody open, change, export or delete what belongs to another', async () => {
    const [response] = await list('form-responses', people.ann)
    const [delivery] = await list('form-deliveries', people.ann)
    const [file] = await list('form-files', people.ann)
    const { filename } = file
    const { bob } = people
    for (const path of [`/form-responses/${response.id}`, `/form-deliveries/${delivery.id}`, `/form-files/${file.id}`, `/form-versions/${response.version}`]) {
      expect((await get(path, people.ann)).status).toBe(200)
      expect((await get(path, bob)).status).toBe(404)
    }
    expect((await site.text(`/form-files/${file.id}/open`, bob)).status).toBe(404)
    expect((await site.text(`/form-files/file/${filename}`, people.ann)).status).toBe(200)
    expect((await site.text(`/form-files/file/${filename}`, bob)).status).toBeGreaterThanOrEqual(403)
    expect((await site.text(`/forms/${formA}/export`, people.ann)).body).toContain('of-a@example.com')
    expect((await site.text(`/forms/${formA}/export`, bob)).status).toBe(404)
    expect((await site.request('POST', `/form-responses/${response.id}/follow-ups/${delivery.id}/retry`, {}, { as: bob })).status).toBe(404)
    expect((await site.request('PATCH', `/form-responses/${response.id}`, { note: 'x' }, { as: bob })).status).toBeGreaterThanOrEqual(403)
    expect((await site.request('DELETE', `/form-responses/${response.id}`, undefined, { as: bob })).status).toBeGreaterThanOrEqual(403)
    expect((await site.request('DELETE', `/form-responses?where[id][equals]=${response.id}`, undefined, { as: bob })).body.docs ?? []).toEqual([])
    expect((await list('form-responses', people.ann))[0].note ?? '').toBe('')
    expect((await site.request('PATCH', `/form-responses/${response.id}`, { note: 'mine' }, { as: people.ann })).status).toBe(200)
    // Guessing through a filter doesn't help either.
    for (const query of [`where[form][equals]=${formA}`, `where[form.title][equals]=A`, `where[search][like]=of-a`]) expect((await get(`/form-responses?${query}`, bob)).body.docs ?? []).toEqual([])
  })

  it('shows restricted answers and files only where someone may see them', async () => {
    const mine = await list('form-responses', people.both)
    const of = (form: Id) => mine.find((response) => response.form === form)
    expect(of(formB)).toMatchObject({ answers: { health: 'Health of of-b' } })
    expect(of(formA).answers).not.toHaveProperty('health')
    expect(of(formA).withheld).toEqual(['health', 'scan'])
    expect((await list('form-responses', people.ann))[0].answers.health).toBe('Health of of-a')
    // Also when the form is filled in, or left out of what was asked for.
    for (const query of ['depth=1', 'depth=0&select[answers]=true']) {
      const { body } = await get(`/form-responses?${query}`, people.both)
      expect(JSON.stringify(body)).toContain('Health of of-b')
      expect(JSON.stringify(body)).not.toContain('Health of of-a')
    }
    const files = await list('form-files', people.both)
    expect(files.map(({ form, question }) => `${form === formA ? 'A' : 'B'} ${question}`).sort()).toEqual(['A cv', 'B cv', 'B scan'])
    expect((await site.text(`/forms/${formA}/export`, people.both)).body).not.toContain('Health of of-a')
  })

  it('tells the site whose form it is', async () => {
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(({ id, doc }) => doc.tenant === (id === formA ? a : b))).toBe(true)
    const { docs } = await site.payload.find({ collection: 'leads' as never, depth: 0, overrideAccess: true }) as unknown as { docs: { email: string; tenant: Id }[] }
    expect(docs.map(({ email, tenant }) => [email, tenant]).sort()).toEqual([['of-a@example.com', a], ['of-b@example.com', b]])
    const senders = mail.mock.calls.map(([{ from, text }]) => [text.trim(), from])
    expect(senders).toEqual(expect.arrayContaining([['of-a@example.com', 'hello@a.example'], ['of-b@example.com', undefined]]))
  })

  it('shows a form on the pages of its own tenant only, when asked', async () => {
    const where = (tenant: Id): Where => ({ tenant: { equals: tenant } })
    expect(await getLiveForm(site.payload, formA)).toMatchObject({ id: formA })
    expect(await getLiveForm(site.payload, formA, { where: where(a) })).toMatchObject({ id: formA })
    expect(await getLiveForm(site.payload, formA, { where: where(b) })).toBeNull()
    const page = { content: [formA, formB].map((id) => ({ type: 'Form', props: { form: { id } } })) }
    expect(Object.keys(await getFormsInPage(site.payload, page, { where: where(b) }))).toEqual([String(formB)])
  })

  it('refuses a new form that its maker could not open', async () => {
    const start = (as: string, data: object = {}) => site.request('POST', '/forms?draft=true&depth=0&start=true', { title: 'New', definition, _status: 'draft', ...data }, { as })
    const before = (await site.payload.count({ collection: 'forms' as never, overrideAccess: true })).totalDocs
    const refused = await start(people.both)
    expect(refused.status).toBe(400)
    expect(JSON.stringify(refused.body)).toContain('choose yours in the menu')
    expect((await site.payload.count({ collection: 'forms' as never, overrideAccess: true })).totalDocs).toBe(before)
    const made = await start(people.both, { tenant: b })
    expect(made.status).toBe(201)
    expect((await site.request('DELETE', `/forms/${made.body.doc.id}`, undefined, { as: people.both })).status).toBe(200)
  })

  it('follows a form that moves, and deletes everything when a tenant leaves', async () => {
    const move = (id: Id, tenant: Id) => site.payload.update({ collection: 'forms' as never, id, data: { tenant, _status: 'published' } as never, overrideAccess: true })
    await move(formA, b)
    expect(await list('form-responses', people.ann)).toEqual([])
    expect(await list('form-responses', people.bob)).toHaveLength(2)
    await move(formA, a)
    expect(await deleteForms(site.payload, { where: { tenant: { equals: a } } })).toEqual({ forms: 1, responses: 1 })
    for (const collection of ['forms', 'form-versions', 'form-responses', 'form-files']) {
      const { docs } = await site.payload.find({ collection: collection as never, depth: 0, overrideAccess: true }) as unknown as { docs: { id: Id; form?: Id }[] }
      expect(docs.length).toBeGreaterThan(0)
      expect(docs.every(({ id, form }) => (collection === 'forms' ? id : form) === formB)).toBe(true)
    }
  })
})

it('says what to do when responses are listed for the tenant plugin too', async () => {
  const site = await createSite({}, { collections: [tenants], plugins: [multiTenantPlugin({ collections: { forms: {}, 'form-responses': {} } as never, userHasAccessToAllTenants: isOwner })] })
  const warn = vi.spyOn(site.payload.logger, 'warn')
  await site.config.onInit!(site.payload)
  expect(warn.mock.calls.map(([entry]) => (entry as { msg: string }).msg)).toEqual([expect.stringMatching(/"form-responses" has the field "tenant".*list only "forms"/)])
})
