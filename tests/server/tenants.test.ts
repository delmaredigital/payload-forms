import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import type { CollectionConfig, PayloadRequest, Where } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createRecord, deleteForms, getFormsInPage, getLiveForm, runFormTasks, type FormDefinition, type FormInfo, type FormsPluginOptions } from '../../src/index.js'
import { createSite, relabeled, transactions, type Site } from './fixture.js'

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
const tenants: CollectionConfig = {
  slug: 'tenants',
  // As the documentation says: Payload alone would keep forms that have responses.
  hooks: { beforeDelete: [async ({ id, req }) => { await deleteForms(req.payload, { where: { tenant: { equals: id } }, req }); await req.payload.delete({ collection: 'leads' as never, where: { tenant: { equals: id } } as never, req, overrideAccess: true }) }] },
  fields: [{ name: 'name', type: 'text' }, { name: 'from', type: 'text' }],
}
const leads: CollectionConfig = { slug: 'leads', versions: false, fields: [{ name: 'email', type: 'text' }] }
const lead = { name: 'lead', type: 'checkbox' as const }
const teamsOf = async (site: Site): Promise<[Id, Id]> => {
  const team = async (name: string) => (await site.payload.create({ collection: 'tenants' as never, data: { name } as never, overrideAccess: true }) as unknown as { id: Id }).id
  return [await team('One'), await team('Two')]
}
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
        from: async ({ payload, form }) => ((await payload.findByID({ collection: 'tenants' as never, id: form.doc.tenant as number, depth: 0, overrideAccess: true })) as { from?: string }).from ?? undefined,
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

  it('shows insights like the responses they come from', async () => {
    const insights = async (form: Id, as: string) => get(`/forms/${form}/insights`, as)
    expect((await insights(formA, people.ann)).body).toMatchObject({ visits: { sent: 1 }, answers: { total: 1 }, withheld: { questions: [] } })
    expect((await insights(formA, people.bob)).status).toBe(404)
    expect((await insights(formB, people.ann)).status).toBe(404)
    expect((await insights(formA, site.tokens.customer)).status).toBe(403)
    const [there, here] = [(await insights(formA, people.both)).body, (await insights(formB, people.both)).body]
    expect(there.withheld.questions).toEqual(['health', 'scan'])
    expect(there.answers.questions.map(({ id }: { id: string }) => id)).toEqual(['email', 'cv'])
    expect(here.answers.questions).toHaveLength(4)
  })

  it('keeps the history of a form and new forms with their tenant', async () => {
    const history = async (as: string) => { const { status, body } = await get('/forms/versions?limit=100&depth=0', as); expect(status).toBe(200); return new Set((body.docs as { parent: Id }[]).map(({ parent }) => parent)) }
    expect([...await history(people.ann)]).toEqual([formA])
    expect([...await history(people.bob)]).toEqual([formB])
    const planted = await site.request('POST', '/forms?depth=0', { title: 'Planted', definition, tenant: a, _status: 'published' }, { as: people.bob })
    expect(planted.status).toBe(400)
    expect(await list('forms', people.ann)).toHaveLength(1)
  })

  it('lets nobody see restricted answers by moving a form to where they may', async () => {
    const { both } = people
    const move = (id: Id, tenant: Id, query = '') => site.request('PATCH', `/forms/${id}?depth=0${query}`, { tenant, _status: query ? 'draft' : 'published' }, { as: both })
    for (const query of ['', '&draft=true']) {
      const refused = await move(formA, b, query)
      expect(refused.status).toBe(403)
      expect(refused.body.errors[0].message).toContain('“tenant”')
    }
    const odd = await site.request('PATCH', `/forms/${formA}?depth=0`, { tenant: { id: b }, _status: 'published' }, { as: both })
    expect(odd.status).toBeGreaterThanOrEqual(400)
    const many = await site.request('PATCH', `/forms?where[id][equals]=${formA}&depth=0`, { tenant: b, _status: 'published' }, { as: both })
    expect(many.body.docs ?? []).toEqual([])
    expect(JSON.stringify((await get('/form-responses', both)).body)).not.toContain('Health of of-a')
    // Everything else about it can still be changed, and those who may see the answers can move it.
    expect((await site.request('PATCH', `/forms/${formA}`, { title: 'A', tenant: a, _status: 'published' }, { as: both })).status).toBe(200)
    expect((await move(formB, a)).status).toBe(200)
    expect((await move(formB, b)).status).toBe(403)
    await site.payload.update({ collection: 'forms' as never, id: formB, data: { tenant: b, _status: 'published' } as never, overrideAccess: true })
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

  it('keeps a form where its editors may put it', async () => {
    const { ann, bob } = people
    const patch = (as: string, data: object, query = '') => site.request('PATCH', `/forms/${formB}?depth=0${query}`, data, { as })
    const stored = async () => (await site.payload.findByID({ collection: 'forms' as never, id: formB, depth: 0, overrideAccess: true }) as unknown as { tenant: Id }).tenant
    // Giving it away would send emails and create records in the name of A.
    for (const query of ['', '&draft=true']) expect((await patch(bob, { tenant: a, _status: query ? 'draft' : 'published' }, query)).status).toBeGreaterThanOrEqual(400)
    expect((await site.request('PATCH', `/forms?where[id][equals]=${formB}`, { tenant: a, _status: 'published' }, { as: bob })).body.docs ?? []).toEqual([])
    expect(await stored()).toBe(b)
    expect((await site.request('POST', `/forms/${formB}/duplicate?depth=0`, { tenant: a }, { as: bob })).status).toBeGreaterThanOrEqual(400)
    // A move that isn't published yet doesn't give the other team the responses.
    await site.payload.update({ collection: 'forms' as never, id: formB, draft: true, data: { tenant: a, _status: 'draft' } as never, overrideAccess: true })
    const taken = await patch(ann, { _status: 'published' })
    expect([taken.status, taken.body.errors[0].message]).toEqual([403, expect.stringContaining('has access to them now')])
    expect(await stored()).toBe(b)
    expect(await list('form-responses', ann)).toHaveLength(1)
    await site.payload.update({ collection: 'forms' as never, id: formB, data: { tenant: b, _status: 'published' } as never, overrideAccess: true })
    expect((await patch(bob, { title: 'B', tenant: b, _status: 'published' })).status).toBe(200)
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
    // A draft moves nothing yet.
    await site.payload.update({ collection: 'forms' as never, id: formA, draft: true, data: { tenant: b, _status: 'draft' } as never, overrideAccess: true })
    expect(await list('form-responses', people.ann)).toHaveLength(1)
    await move(formA, b)
    expect(await list('form-responses', people.ann)).toEqual([])
    expect(((await get('/forms/versions?limit=100&depth=0', people.ann)).body.docs as { parent: Id }[]).map(({ parent }) => parent)).not.toContain(formA)
    expect(await list('form-responses', people.bob)).toHaveLength(2)
    await move(formA, a)
    // Nobody works there anymore.
    await site.payload.delete({ collection: 'users', where: { email: { in: ['ann@example.com', 'both@example.com'] } }, overrideAccess: true })
    await site.payload.delete({ collection: 'tenants' as never, id: a, overrideAccess: true })
    for (const collection of ['forms', 'form-versions', 'form-responses', 'form-files']) {
      const { docs } = await site.payload.find({ collection: collection as never, depth: 0, overrideAccess: true }) as unknown as { docs: { id: Id; form?: Id }[] }
      expect(docs.length).toBeGreaterThan(0)
      expect(docs.every(({ id, form }) => (collection === 'forms' ? id : form) === formB)).toBe(true)
    }
  })
})

describe('what a rule on forms means for what belongs to them', () => {
  let rule: boolean | Where
  let openToAll = false
  let site: Site
  let own: Id
  let other: Id
  const forms: Id[] = []
  beforeAll(async () => {
    const teams: CollectionConfig = { slug: 'tenants', fields: [{ name: 'name', type: 'text' }, { name: 'tags', type: 'select', hasMany: true, options: ['x', 'y'] }] }
    site = await createSite({
      access: { manage: ({ req }) => (req.user?.collection === 'users' ? rule : false) },
      overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: ({ req }) => (req.user?.collection === 'users' && !openToAll ? rule : true) }, fields: [
        ...collection.fields, { ...tenantField, required: false }, { name: 'others', type: 'relationship', relationTo: 'tenants' as never, hasMany: true }, { name: 'rank', type: 'number', hidden: true }, { name: 'place', type: 'group', fields: [{ name: 'city', type: 'text' }] },
      ] }) },
    }, { collections: [teams] })
    const team = async (name: string, tags: string[]) => ((await site.payload.create({ collection: 'tenants' as never, data: { name, tags } as never, overrideAccess: true })) as unknown as { id: Id }).id
    const [one, two] = [await team('One', ['x']), await team('Two', ['y'])]
    own = one
    other = two
    for (const data of [{ tenant: one, rank: 1, place: { city: 'Rome' } }, { tenant: two, rank: 2, others: [one] }, { rank: 3, others: [one, two] }, {}]) {
      forms.push((await site.createForm({ title: `Form ${forms.length}`, ...data })).id)
      await site.submit(forms.at(-1), { answers: { email: 'a@example.com' } })
    }
  }, 60_000)

  // Whoever sees a form sees what belongs to it, and nobody else does. In every way that a rule can be written.
  it.each<[string, () => boolean | Where]>([
    ['everything', () => true], ['nothing', () => false], ['an empty query', () => ({})], ['an id', () => ({ id: { equals: forms[1] } })], ['ids', () => ({ id: { not_in: [forms[0]] } })],
    ['a relationship', () => ({ tenant: { equals: own } })], ['any but one', () => ({ tenant: { not_equals: own } })], ['none of a list', () => ({ tenant: { not_in: [own] } })], ['an empty list', () => ({ tenant: { in: [] } })],
    ['one that is not set', () => ({ tenant: { exists: false } })], ['a field of a relationship', () => ({ 'tenant.name': { equals: 'Two' } })], ['a field of a relationship that is empty', () => ({ 'tenant.name': { exists: false } })], ['or not', () => ({ 'tenant.name': { exists: true } })], ['a list in a relationship', () => ({ 'tenant.tags': { in: ['x'] } })],
    ['several relationships', () => ({ others: { in: [own] } })], ['a hidden field', () => ({ rank: { greater_than: 1 } })], ['a group', () => ({ 'place.city': { equals: 'Rome' } })],
    ['several at once', () => ({ tenant: { equals: own }, rank: { equals: 1 } })], ['or', () => ({ or: [{ tenant: { equals: own } }, { rank: { equals: 3 } }] })],
    ['and with or in it', () => ({ and: [{ or: [{ rank: { equals: 1 } }, { rank: { equals: 2 } }] }, { tenant: { not_equals: own } }] })], ['or next to a field', () => ({ rank: { less_than: 3 }, or: [{ tenant: { equals: own } }, { id: { equals: forms[2] } }] })],
  ])('a rule with %s', async (_, make) => {
    rule = make()
    const see = async (path: string, key: string) => {
      const { status, body } = await site.request('GET', `${path}?limit=100&depth=0`, undefined, { as: site.tokens.editor })
      return status === 403 ? [] : (expect(status).toBe(200), [...new Set((body.docs as Record<string, Id>[]).map((doc) => doc[key]!))].sort())
    }
    const seen = await see('/forms', 'id')
    expect(await see('/form-responses', 'form')).toEqual(seen)
    expect(await see('/form-versions', 'form')).toEqual(seen)
    expect(await see('/forms/versions', 'parent')).toEqual(seen)
    if (rule === true) expect(seen).toHaveLength(4)
  })

  it('a rule that fails keeps the fields that could decide, and a group is compared by what decides', async () => {
    let answer = (): boolean | Where => ({ 'place.city': { equals: 'Rome' } })
    const other = await createSite({
      access: { readRestricted: () => answer() },
      overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { type: 'row', fields: [{ name: 'place', type: 'group', fields: [{ name: 'city', type: 'text' }, { name: 'zip', type: 'text' }] }] }] }) },
    })
    const { id } = await other.createForm({ place: { city: 'Oslo', zip: '1' } })
    await other.submit(id, { answers: { email: 'a@example.com' } })
    const change = async (data: object) => (await other.request('PATCH', `/forms/${id}`, { ...data, _status: 'published' }, { as: other.tokens.editor })).status
    expect(await change({ place: { zip: '2' } })).toBe(200)
    expect(await change({ place: { city: 'Oslo', zip: '3' } })).toBe(200)
    expect(await change({ place: { city: 'Rome' } })).toBe(403)
    // Nothing that is added to it makes it look unchanged.
    for (const more of [{ id: 'Oslo' }, { relationTo: 'x', id: 'Oslo' }, { id: null }]) expect(await change({ place: { ...more, city: 'Rome' } })).toBe(403)
    await change({ 'place.city': 'Rome' })
    expect((await other.payload.findByID({ collection: 'forms' as never, id, overrideAccess: true }) as unknown as { place: { city: string } }).place.city).toBe('Oslo')
    answer = () => { throw new Error('No connection') }
    expect(await change({ definition: relabeled('New'), place: { city: 'Oslo' } })).toBe(200)
    expect(await change({ place: { city: 'Rome' } })).toBe(403)
  })

  it('ordinary edits are not refused by mistake', async () => {
    let edit: (status?: string) => Where
    let draftsOnly = false
    const teams: CollectionConfig = { slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }
    const site = await createSite({ overrides: { forms: (collection) => ({ ...collection, trash: true, access: { ...collection.access, update: ({ data }) => (draftsOnly && data?._status === 'published' ? false : edit(data?._status)) }, fields: [...collection.fields, tenantField] }) } }, { collections: [teams] })
    const [one, two] = await teamsOf(site)
    const { id } = await site.createForm({ title: 'Yearly', tenant: one })
    await site.submit(id, { answers: { email: 'a@example.com' } })
    const change = async (data: object, query = '') => (await site.request('PATCH', `/forms/${id}?depth=0${query}`, data, { as: site.tokens.editor })).status
    // Someone who may only work on drafts of their team, while the form is live and has responses.
    await site.payload.update({ collection: 'forms' as never, id, draft: true, data: { title: 'Yearly 2', _status: 'draft' } as never, overrideAccess: true })
    edit = () => ({ and: [{ tenant: { equals: one } } as Where, { _status: { equals: 'draft' } }] })
    expect(await change({ title: 'Yearly 3', tenant: one, _status: 'draft' }, '&draft=true&builder=true')).toBe(200)
    expect(await change({ tenant: two, _status: 'draft' }, '&draft=true')).toBe(403)
    // A part that only the database understands doesn't matter while it stays the same.
    edit = () => ({ tenant: { in: [one, two] }, title: { like: 'Year' } })
    expect(await change({ title: 'Yearly', _status: 'published' })).toBe(200)
    expect(await change({ tenant: two, _status: 'published' })).toBe(200)
    expect(await change({ tenant: null, _status: 'draft' }, '&draft=true')).toBe(403)
    // The same while the draft differs from the live form. The rule accepts both.
    edit = () => ({ tenant: { in: [one, two] }, title: { like: 'Year' } })
    expect(await change({ title: 'Yearly 4', tenant: two, _status: 'draft' }, '&draft=true')).toBe(403)
    await site.payload.update({ collection: 'forms' as never, id, draft: true, data: { title: 'Yearly 4', tenant: two, _status: 'draft' } as never, overrideAccess: true })
    expect(await change({ title: 'Yearly 4', keepDays: 9, _status: 'draft' }, '&draft=true')).toBe(200)
    expect(await change({ title: 'Yearly 4', tenant: one, _status: 'draft' }, '&draft=true')).toBe(200)
    expect(await change({ title: 'Yearly 4', tenant: two, _status: 'draft' }, '&draft=true')).toBe(200)
    // Someone who may not publish can bring back a published version as a draft.
    const { docs: [old] } = await site.payload.findVersions({ collection: 'forms' as never, where: { and: [{ parent: { equals: id } }, { 'version._status': { equals: 'published' } }] }, sort: '-createdAt', limit: 1, overrideAccess: true })
    draftsOnly = true
    expect((await site.request('POST', `/forms/versions/${old!.id}?draft=true`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect(await change({ _status: 'published' })).toBe(403)
    draftsOnly = false
    // Publishing for one team, and drafts for both.
    await site.payload.update({ collection: 'forms' as never, id, data: { tenant: two, _status: 'published' } as never, overrideAccess: true })
    edit = (status) => ({ tenant: { in: status === 'published' ? [one] : [one, two] } })
    expect((await site.request('POST', `/forms/versions/${old!.id}?draft=true`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect((await site.request('POST', `/forms/versions/${old!.id}`, undefined, { as: site.tokens.editor })).status).toBeGreaterThanOrEqual(403)
    // Into the trash and back.
    edit = () => ({ tenant: { equals: two } })
    expect(await change({ deletedAt: new Date().toISOString() })).toBe(200)
    expect(await change({ deletedAt: null }, '&trash=true')).toBe(200)
    expect(await deleteForms(site.payload, { where: { tenant: { equals: two } } })).toEqual({ forms: 1, responses: 1 })
  })

  it('opening edits to everyone does not open responses, and odd values count as no', async () => {
    let one: Id, two: Id
    const teams: CollectionConfig = { slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }
    let mine: Where
    const site = await createSite({
      access: { manage: ({ req }) => (req.user?.collection === 'users' ? mine : false) },
      overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, update: ({ req }) => Boolean(req.user) }, fields: [...collection.fields, tenantField, { name: 'rank', type: 'number' }] }) },
    }, { collections: [teams] })
    ;[one, two] = await teamsOf(site)
    mine = { tenant: { equals: two } }
    const { id } = await site.createForm({ title: 'Of one', tenant: one })
    await site.submit(id, { answers: { email: 'a@example.com' } })
    const own = await site.createForm({ title: 'Of two', tenant: two, rank: 1 })
    const change = async (form: Id, data: object, query = '') => (await site.request('PATCH', `/forms/${form}?depth=0${query}`, data, { as: site.tokens.editor })).status
    // They may edit it, as the site said. But not take it.
    expect(await change(id, { title: 'Edited', _status: 'published' })).toBe(200)
    expect(await change(id, { tenant: two, _status: 'published' })).toBe(403)
    expect((await site.request('GET', '/form-responses', undefined, { as: site.tokens.editor })).body.docs).toEqual([])
    expect((await site.request('POST', '/forms?depth=0', { title: 'New', definition: relabeled('Email'), tenant: one, _status: 'published' }, { as: site.tokens.editor })).status).toBe(400)
    // A move that someone else prepared: publishing it is what gives the responses away. Both teams as the one who publishes.
    const prepare = (tenant: Id) => site.payload.update({ collection: 'forms' as never, id, draft: true, data: { tenant, _status: 'draft' } as never, overrideAccess: true })
    await prepare(two)
    for (const team of [one, two]) {
      mine = { tenant: { equals: team } }
      expect(await change(id, { _status: 'published' })).toBe(403)
    }
    // Neither does someone who may manage every draft, but only the live forms of one team.
    mine = { or: [{ _status: { equals: 'draft' } }, { tenant: { equals: one } } as Where] }
    expect(await change(id, { _status: 'published' })).toBe(403)
    // Someone of both teams can.
    mine = { tenant: { in: [one, two] } }
    expect(await change(id, { _status: 'published' })).toBe(200)
    expect(await change(id, { tenant: one, _status: 'published' })).toBe(200)
    // Someone who may see every live form still doesn't get the responses of A.
    mine = { or: [{ _status: { equals: 'published' } }, { tenant: { equals: two } } as Where] }
    await prepare(two)
    expect(await change(id, { _status: 'published' })).toBe(403)
    await site.payload.update({ collection: 'forms' as never, id, data: { tenant: one, _status: 'published' } as never, overrideAccess: true })
    // Someone who may only work on drafts can take back a move that isn't live, but not make one.
    mine = { and: [{ tenant: { in: [one, two] } } as Where, { _status: { equals: 'draft' } }] }
    await prepare(two)
    expect(await change(id, { tenant: one, _status: 'draft' }, '&draft=true')).toBe(200)
    expect(await change(id, { tenant: two, _status: 'draft' }, '&draft=true')).toBe(403)
    // Everyone may open drafts. A live form that has one is still not theirs.
    mine = { or: [{ tenant: { equals: two } } as Where, { _status: { equals: 'draft' } }] }
    await site.payload.update({ collection: 'forms' as never, id, draft: true, data: { title: 'Pending', _status: 'draft' } as never, overrideAccess: true })
    for (const query of ['', '&draft=true']) expect(await change(id, { tenant: two, _status: query ? 'draft' : 'published' }, query)).toBe(403)
    const seen = async () => (await site.request('GET', '/form-responses', undefined, { as: site.tokens.editor })).body.docs
    expect(await seen()).toEqual([])
    // Not by taking it offline either, which they may.
    expect(await change(id, { _status: 'draft' })).toBe(200)
    expect(await seen()).toEqual([])
    expect(await change(id, { tenant: two, _status: 'published' })).toBe(403)
    // Nor can they have them deleted, or learn how many there are.
    expect(await change(id, { keepDays: 1, _status: 'published' })).toBe(403)
    const refused = await site.request('DELETE', `/forms/${id}`, undefined, { as: site.tokens.editor })
    expect([refused.status, JSON.stringify(refused.body).includes('1 response')]).toEqual([409, false])
    mine = { and: [{ or: [{ _status: { equals: 'draft' } }, { tenant: { equals: one } } as Where] }] }
    expect(await seen()).toHaveLength(1)
    mine = { tenant: { not_equals: 1 } }
    for (const tenant of ['1', '01', ' 1', '1.0', '1e0', true, [2, 1], [1], { id: 1 }, 1]) expect(await change(own.id, { tenant, _status: 'draft' }, '&draft=true'), JSON.stringify(tenant)).toBeGreaterThanOrEqual(400)
    mine = { tenant__name: { equals: 'Two' } } as Where
    expect(await change(own.id, { tenant: one, _status: 'draft' }, '&draft=true')).toBe(403)
    expect(await change(own.id, { title: 'Still mine', _status: 'draft' }, '&draft=true')).toBe(200)
  })

  it('only someone who may delete responses can have them deleted after some days', async () => {
    let remove = false
    let own: (() => Where) | undefined
    const site = await createSite({
      overrides: { responses: (collection) => ({ ...collection, access: { ...collection.access, delete: (args) => own?.() ?? collection.access!.delete!(args) } }), forms: (collection) => ({ ...collection, access: { ...collection.access, delete: () => remove } }) },
    })
    const { id } = await site.createForm({ keepDays: 30 })
    const change = async (data: object, query = '') => (await site.request('PATCH', `/forms/${id}?depth=0${query}`, data, { as: site.tokens.editor })).status
    // Without responses there is nothing to delete.
    expect(await change({ keepDays: 20, _status: 'published' })).toBe(200)
    await site.submit(id, { answers: { email: 'a@example.com' } })
    expect(await change({ keepDays: 1, _status: 'published' })).toBe(403)
    // Nor in steps: as a draft, or while the form is offline.
    expect(await change({ keepDays: 1, _status: 'draft' }, '&draft=true')).toBe(200)
    expect(await change({ _status: 'published' })).toBe(403)
    expect(await change({ keepDays: 1, _status: 'draft' })).toBe(200)
    expect(await change({ _status: 'published' })).toBe(403)
    // Everything else, and keeping them longer, is fine.
    expect(await change({ keepDays: 20, title: 'New', _status: 'published' })).toBe(200)
    expect(await change({ keepDays: 40, _status: 'published' })).toBe(200)
    expect(await change({ keepDays: null, _status: 'published' })).toBe(200)
    expect(await change({ keepDays: 40, _status: 'published' })).toBe(403)
    // A site can have another rule for the responses themselves.
    own = () => ({ 'form.title': { equals: 'New' } })
    expect(await change({ keepDays: 40, _status: 'published' })).toBe(200)
    own = () => ({ note: { equals: 'Handled' } })
    expect(await change({ keepDays: 1, _status: 'published' })).toBe(403)
    own = undefined
    remove = true
    expect(await change({ keepDays: 1, _status: 'published' })).toBe(200)
  })

  it('nor by keeping one language as a draft', async () => {
    const site = await createSite({
      overrides: { forms: (collection) => ({ ...collection, versions: { ...(collection.versions as object), drafts: { ...((collection.versions as { drafts: object }).drafts), localizeStatus: true } }, access: { ...collection.access, delete: () => false }, fields: [...collection.fields, { name: 'intro', type: 'text', localized: true }] } as CollectionConfig) },
    }, { plugins: [(config) => ({ ...config, experimental: { ...config.experimental, localizeStatus: true }, localization: { locales: ['en', 'de'], defaultLocale: 'en', fallback: false } })] })
    for (const query of ['', '&locale=de', '&locale=all', '&draft=true']) for (const _status of ['draft', 'published', undefined]) {
      const { id } = await site.createForm({ keepDays: 30 })
      await site.payload.update({ collection: 'forms' as never, id, locale: 'de', data: { _status: 'published' } as never, overrideAccess: true })
      await site.submit(id, { answers: { email: 'a@example.com' } })
      await site.request('PATCH', `/forms/${id}?select[title]=true${query}`, { keepDays: 1, ...(_status && { _status }) }, { as: site.tokens.editor })
      const { docs: [version] } = await site.payload.find({ collection: 'form-versions' as never, where: { form: { equals: id } }, sort: '-number', limit: 1, overrideAccess: true })
      expect((version as unknown as { keepDays: number }).keepDays, `${query} ${_status}`).toBe(30)
    }
  })

  it('a rule can look at what is sent', async () => {
    // The site takes out what stays the same, and saves another form on the way.
    let other: Id | undefined
    const site = await createSite({ overrides: { forms: (collection) => ({ ...collection, hooks: { ...collection.hooks,
      beforeOperation: [...(collection.hooks?.beforeOperation ?? []), ({ args, operation }: any) => { if (operation.startsWith('update') && args.data.keepDays === 30) delete args.data.keepDays; return args }],
      beforeValidate: [...(collection.hooks?.beforeValidate ?? []), async ({ data, originalDoc, req }: any) => {
        if (other !== undefined && originalDoc?.id !== other) await req.payload.update({ collection: 'forms', id: other, data: { title: 'No', keepDays: 5 }, req, overrideAccess: true })
        return data
      }],
    }, access: { ...collection.access, update: ({ data }) => Boolean(data) && data!.keepDays === undefined && data!.title !== 'No' } }) } })
    const { id } = await site.createForm({ keepDays: 30 })
    const change = async (data: object, query = '') => (await site.request('PATCH', `/forms/${id}?depth=0${query}`, data, { as: site.tokens.editor })).status
    for (const query of ['', '&draft=true', '', '&draft=true']) {
      other ??= query && (await site.createForm()).id || undefined
      expect(await change({ title: 'New' + query, _status: query ? 'draft' : 'published' }, query)).toBe(200)
      expect(await change({ title: 'Newer' + query, keepDays: 30, _status: query ? 'draft' : 'published' }, query)).toBe(200)
      expect(await change({ title: 'No' }, query)).toBe(403)
      expect(await change({ keepDays: 40 }, query)).toBe(403)
    }
  })

  it('a rule can let someone change drafts only, and not every field', async () => {
    const site = await createSite({ overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, update: ({ data }) => data?._status === 'draft' && data.keepDays === undefined } }) } })
    const { id } = await site.createForm({ keepDays: 30 })
    const change = async (data: object) => (await site.request('PATCH', `/forms/${id}?depth=0&draft=true`, data, { as: site.tokens.editor })).status
    // Again and again, as the builder does it.
    for (const title of ['One', 'Two', 'Three']) expect(await change({ title, _status: 'draft' }), title).toBe(200)
    expect(await change({ keepDays: 3, _status: 'draft' })).toBe(403)
    expect((await site.request('PATCH', `/forms/${id}?depth=0`, { title: 'Four', _status: 'published' }, { as: site.tokens.editor })).status).toBe(403)
  })

  it('nor without a user, where a site lets in requests with a key', async () => {
    const key = ({ req }: { req: { headers: Headers } }) => req.headers.get('x-key') === 'yes'
    const site = await createSite({ overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, update: key, delete: () => false } }) } })
    const { id } = await site.createForm({ keepDays: 30 })
    await site.submit(id, { answers: { email: 'a@example.com' } })
    const change = async (data: object) => (await site.request('PATCH', `/forms/${id}?depth=0`, { ...data, _status: 'published' }, { headers: { 'x-key': 'yes' } })).status
    expect(await change({ title: 'New' })).toBe(200)
    expect(await change({ keepDays: 1 })).toBe(403)
  })

  it('a field per language can not decide', async () => {
    const site = await createSite({
      access: { readRestricted: () => ({ 'place.city': { equals: 'Rome' } }) },
      overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { name: 'place', type: 'group', localized: true, fields: [{ name: 'city', type: 'text' }] }] }) },
    }, { plugins: [(config) => ({ ...config, localization: { locales: ['en', 'de'], defaultLocale: 'en' } })] })
    const { id } = await site.createForm({ place: { city: 'Oslo' } })
    await site.submit(id, { answers: { email: 'a@example.com' } })
    for (const [query, place] of [['&locale=all', { en: { city: 'Rome' }, de: { city: 'Rome' } }], ['&locale=de', { city: 'Rome' }], ['', { city: 'Rome' }]] as const) {
      const { status, body } = await site.request('PATCH', `/forms/${id}?depth=0${query}`, { place, _status: 'published' }, { as: site.tokens.editor })
      expect([status, body.errors?.[0].message]).toEqual([400, expect.stringContaining('each language')])
    }
  })

  it.each([['offices.region', 'array'], ['parts.region', 'blocks'], ['shared.region', 'blocks used in several places']])('nor one inside a list: %s', async (path) => {
    const region = { name: 'region', type: 'text' as const, localized: true }
    const site = await createSite({
      access: { readRestricted: () => ({ [path]: { equals: 'North' } }) },
      overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { name: 'offices', type: 'array', fields: [region] }, { name: 'parts', type: 'blocks', blocks: [{ slug: 'part', fields: [region] }] }, { name: 'shared', type: 'blocks', blockReferences: ['office' as never], blocks: [] }] }) },
    }, { plugins: [(config) => ({ ...config, blocks: [{ slug: 'office', fields: [region] }], localization: { locales: ['en', 'de'], defaultLocale: 'en' } })] })
    const { status, body } = await site.request('POST', '/forms', { title: 'New', definition: relabeled('Email') }, { as: site.tokens.editor })
    expect([status, body.errors?.[0].message]).toEqual([400, expect.stringContaining('each language')])
  })

  it('a rule that fails does not blame a field per language', async () => {
    const site = await createSite({
      access: { readRestricted: () => { throw new Error('No connection') } },
      overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { name: 'intro', type: 'text', localized: true }] }) },
    }, { plugins: [(config) => ({ ...config, localization: { locales: ['en', 'de'], defaultLocale: 'en' } })] })
    const { id } = await site.createForm({ intro: 'Hello' })
    await site.submit(id, { answers: { email: 'a@example.com' } })
    const change = async (data: object) => (await site.request('PATCH', `/forms/${id}?depth=0`, { definition: relabeled('New'), ...data, _status: 'published' }, { as: site.tokens.editor })).status
    expect(await change({ intro: 'Hello' })).toBe(200)
    expect(await change({ intro: 'Other' })).toBe(403)
  })

  it('people who may only create forms still can, where they belong', async () => {
    let one: Id, two: Id
    let edit: boolean | Where = false
    const teams: CollectionConfig = { slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }
    const site = await createSite({
      access: { manage: ({ req }) => (req.user?.collection === 'users' ? { tenant: { equals: one } } : false) },
      overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, update: () => edit }, fields: [...collection.fields, tenantField] }) },
    }, { collections: [teams] })
    ;[one, two] = await teamsOf(site)
    const make = (tenant: Id) => site.request('POST', '/forms?depth=0', { title: 'New', definition: relabeled('Email'), tenant, _status: 'published' }, { as: site.tokens.editor })
    expect((await make(two)).status).toBe(400)
    const { status, body } = await make(one)
    expect(status).toBe(201)
    const change = async (data: object) => (await site.request('PATCH', `/forms/${body.doc.id}?depth=0`, { ...data, _status: 'published' }, { as: site.tokens.editor })).status
    expect(await change({ title: 'Other' })).toBe(403)
    edit = { tenant: { equals: one } }
    expect(await change({ title: 'Other' })).toBe(200)
    expect(await change({ tenant: two })).toBe(403)
  })

  it('a stricter rule on the collection alone counts everywhere', async () => {
    const strict = await createSite({ overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: () => ({ title: { equals: 'Open' } }) } }) } })
    for (const title of ['Open', 'Closed']) await strict.submit((await strict.createForm({ title })).id, { answers: { email: 'a@example.com' } })
    for (const path of ['/forms', '/forms/versions', '/form-versions', '/form-responses']) expect((await strict.request('GET', path, undefined, { as: strict.tokens.editor })).body.docs, path).toHaveLength(1)
  })

  it.each<[string, () => Where, () => object, boolean]>([
    ['another team', () => ({ tenant: { equals: own } }), () => ({ tenant: other }), false], ['no team', () => ({ tenant: { equals: own } }), () => ({ tenant: null }), false],
    ['one of their teams', () => ({ tenant: { in: [own, other] } }), () => ({ tenant: other }), true], ['a team by its name', () => ({ 'tenant.name': { in: ['One', 'Two'] } }), () => ({ tenant: other }), true],
    ['a team with another name', () => ({ 'tenant.name': { equals: 'One' } }), () => ({ tenant: other }), false], ['another team that a second part allows', (): Where => ({ or: [{ tenant: { equals: own } } as Where, { rank: { less_than: 5 } }] }), () => ({ tenant: other }), true],
    ['another team that one of none allows', (): Where => ({ or: [{ tenant: { equals: own } } as Where, { or: [] }] }), () => ({ tenant: other }), false],
    ['another city', () => ({ 'place.city': { not_equals: 'Oslo' } }), () => ({ place: { city: 'Oslo' } }), false], ['a city that is allowed', () => ({ 'place.city': { not_equals: 'Oslo' } }), () => ({ place: { city: 'Bari' } }), true],
    ['something that only the database could tell', () => ({ 'place.city': { like: 'Rom' } }), () => ({ place: { city: 'Romance' } }), false], ['anything else', () => ({ 'place.city': { like: 'Rom' } }), () => ({ title: 'Form 0' }), true],
  ])('a form can move to %s, or not', async (_, make, data, fine) => {
    rule = make()
    const { status } = await site.request('PATCH', `/forms/${forms[0]}`, { ...data(), _status: 'published' }, { as: site.tokens.editor })
    expect(status).toBe(fine ? 200 : 403)
    await site.payload.update({ collection: 'forms' as never, id: forms[0]!, data: { tenant: own, place: { city: 'Rome' }, _status: 'published' } as never, overrideAccess: true })
  })

  it('nobody makes a form outside their own query, also when they could read it', async () => {
    rule = { tenant: { equals: own } }
    openToAll = true
    const make = (tenant?: Id) => site.request('POST', '/forms?depth=0', { title: 'Made', definition: relabeled('Email'), tenant, _status: 'published' }, { as: site.tokens.editor })
    rule = { or: [] }
    expect((await make(own)).status).toBe(400)
    rule = { tenant: { equals: own } }
    const refused = await make()
    expect([refused.status, refused.body.errors[0].message]).toEqual([400, expect.stringContaining('wouldn’t be able to open')])
    const { status, body } = await make(own)
    expect(status).toBe(201)
    await site.payload.delete({ collection: 'forms' as never, id: body.doc.id, overrideAccess: true })
  })

  it('opening forms to everyone opens nothing else', async () => {
    rule = true
    for (const as of [undefined, site.tokens.customer]) {
      expect((await site.request('GET', '/forms', undefined, { as })).body.docs).toHaveLength(4)
      for (const path of ['/form-responses', '/form-versions', '/form-deliveries', '/forms/versions']) expect((await site.request('GET', path, undefined, { as })).status).toBe(403)
      expect((await site.text(`/forms/${forms[0]}/export`, as)).status).toBeGreaterThanOrEqual(403)
    }
  })
})

it('asks again when a request is used for someone else', async () => {
  const site = await createSite({ access: { readRestricted: ({ req }) => ({ title: { equals: req.user?.email === 'users@example.com' ? 'Mine' : 'None' } }) } })
  const form = await site.createForm({ title: 'Mine', definition: { pages: [{ id: 'p', questions: [{ id: 'health', type: 'shortText', label: 'Health', restricted: true }] }] } })
  await site.submit(form.id, { answers: { health: 'Secret' } })
  const [user, other] = [await site.payload.find({ collection: 'users', overrideAccess: true }).then(({ docs }) => ({ ...docs[0]!, collection: 'users' })), { id: 999, email: 'other@example.com', collection: 'users' }]
  const req = { user, context: {} } as unknown as PayloadRequest
  // Without the form, so that what is stored has to be looked up.
  const read = async () => JSON.stringify((await site.payload.find({ collection: 'form-responses' as never, select: { answers: true } as never, req, overrideAccess: false })).docs)
  expect(await read()).toContain('Secret')
  req.user = other as never
  expect(await read()).not.toContain('Secret')
})

it.each([['a query', 'teams'], ['a query about something else', { title: { not_equals: 'Locked' } }], ['a plain yes', true]])('lets nobody who may not see responses hand them to another team, with %s', async (_, update) => {
  let one: Id, two: Id
  // The site lets this person build forms of both teams, but the responses are for others.
  const site = await createSite({
    access: { manage: () => false },
    overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: ({ req }) => Boolean(req.user), update: ({ req }) => (req.user ? (update === 'teams' ? { tenant: { in: [one, two] } } : update) as never : false) }, fields: [...collection.fields, tenantField as never] }) },
  }, { collections: [{ slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }] })
  ;[one, two] = await teamsOf(site)
  const { id } = await site.createForm({ tenant: one })
  const move = (tenant: Id, more: object = {}) => site.request('PATCH', `/forms/${id}?depth=0`, { tenant, ...more }, { as: site.tokens.editor })
  // Without responses, there is nothing to give away.
  expect([(await move(two)).status, (await move(one)).status]).toEqual([200, 200])
  await site.submit(id, { answers: { email: 'secret@example.com' } })
  expect((await move(two)).body.errors[0].message).toContain('only someone who has access to them')
  expect((await move(one, { title: 'Other title' })).body.doc).toMatchObject({ tenant: one, title: 'Other title' })
})

it.each([['none', { id: { in: [] } }], ['another form', { id: { equals: 999 } }], ['only drafts', { _status: { equals: 'draft' } }], ['forms of another kind', { title: { equals: 'Locked' } }]])('counts a rule that leaves this form out as not seeing it: %s', async (_, own) => {
  const site = await createSite({
    access: { manage: ({ req }) => (req.user ? own as never : false) },
    overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: ({ req }) => Boolean(req.user), update: ({ req }) => Boolean(req.user) }, fields: [...collection.fields, tenantField as never] }) },
  }, { collections: [{ slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }] })
  const [one, two] = await teamsOf(site)
  const { id } = await site.createForm({ tenant: one })
  await site.submit(id, { answers: { email: 'secret@example.com' } })
  const change = async (data: object) => (await site.request('PATCH', `/forms/${id}?depth=0`, data, { as: site.tokens.editor })).status
  expect(await change({ tenant: two })).toBe(403)
  expect((await site.payload.findByID({ collection: 'forms', id, depth: 0, overrideAccess: true } as never) as { tenant?: unknown }).tenant).toBe(one)
})

it('takes who made a form, and values per language, for something that can decide too', async () => {
  const site = await createSite({
    access: { manage: () => false },
    overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: ({ req }) => Boolean(req.user), update: ({ req }) => Boolean(req.user) }, fields: [...collection.fields.filter((field) => !('name' in field) || field.name !== 'createdBy'), { name: 'createdBy', type: 'text' }, { name: 'team', type: 'text', localized: true }] }) },
  }, { plugins: [(config) => ({ ...config, localization: { locales: ['en', 'de'], defaultLocale: 'en' } })] })
  const { id } = await site.createForm({ createdBy: 'ann', team: 'one' })
  await site.submit(id, { answers: { email: 'secret@example.com' } })
  const change = async (data: object, locale = 'en') => (await site.request('PATCH', `/forms/${id}?depth=0&locale=${locale}`, data, { as: site.tokens.editor })).status
  for (const locale of ['en', 'de', 'en', 'de']) expect(await change({ title: `Title ${locale}` }, locale), locale).toBe(200)
  expect(await change({ createdBy: 'bob' })).toBe(403)
  expect(await change({ team: 'two' })).toBe(403)
  expect(await change({ team: 'two' }, 'de')).toBe(403)
  await change({ team: { en: 'one', de: 'two' } }, 'all')
  const { team } = await site.payload.findByID({ collection: 'forms', id, locale: 'all', overrideAccess: true } as never) as unknown as { team: Record<string, string> }
  expect([team.en, team.de ?? 'one']).toEqual(['one', 'one'])
})

it('starts a form for the team that the site picks', async () => {
  let one: Id, two: Id
  const site = await createSite({
    access: { manage: ({ req }) => (req.user ? { tenant: { equals: one } } : false) },
    overrides: { forms: (collection) => ({ ...collection, fields: [...collection.fields, { ...tenantField, defaultValue: ({ req }: { req: PayloadRequest }) => [one, two].find((id) => String(id) === req.headers.get('x-team')) } as never] }) },
  }, { collections: [{ slug: 'tenants', fields: [{ name: 'name', type: 'text' }] }] })
  ;[one, two] = await teamsOf(site)
  const start = (team?: string) => site.request('POST', '/forms?draft=true&depth=0&start=true', { title: 'New', definition, _status: 'draft' }, { as: site.tokens.editor, ...(team && { headers: { 'x-team': team } }) })
  expect((await start(String(one))).body.doc).toMatchObject({ tenant: one })
  expect((await start(String(two))).status).toBe(400)
  expect((await start()).status).toBe(400)
})

it('says what to do when responses are listed for the tenant plugin too', async () => {
  const site = await createSite({}, { collections: [tenants], plugins: [multiTenantPlugin({ collections: { forms: {}, 'form-responses': {} } as never, userHasAccessToAllTenants: isOwner })] })
  const warn = vi.spyOn(site.payload.logger, 'warn')
  await site.config.onInit!(site.payload)
  expect(warn.mock.calls.map(([entry]) => (entry as { msg: string }).msg)).toEqual([expect.stringMatching(/"form-responses" has the field "tenant".*list only "forms"/)])
})

it('says when something could not be deleted, and finishes it later', async () => {
  let broken = true
  const site = await createSite({ overrides: { deliveries: (collection) => ({ ...collection, hooks: { ...collection.hooks, beforeDelete: [() => { if (broken) throw new Error('Storage is away') }] } }) } })
  const form = await site.createForm({ followUps: [{ id: 'mail', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hi' }] })
  site.payload.sendEmail = vi.fn()
  await site.submit(form.id, { answers: { email: 'a@example.com' } })
  const left = async () => (await site.payload.count({ collection: 'form-deliveries' as never, overrideAccess: true })).totalDocs
  expect(await left()).toBe(1)
  await expect(deleteForms(site.payload, { where: { id: { equals: form.id } } })).rejects.toThrow(/could not delete the responses(?!.*Storage)/)
  // Without transactions, the response is gone and its follow-up is left. Nobody but the log learns why.
  const log = vi.spyOn(site.payload.logger, 'error')
  // MongoDB doesn't show what is left. It's found by a note, once nobody can still be at it.
  await site.payload.db.updateMany({ collection: 'form-locks' as never, where: {}, data: { createdAt: new Date(Date.now() - 20 * 60_000).toISOString() } })
  await runFormTasks(site.payload)
  const problem = expect.objectContaining({ msg: expect.stringContaining('Storage is away') })
  if (!transactions) expect(log).toHaveBeenCalledWith(problem)
  broken = false
  await deleteForms(site.payload, { where: { id: { equals: form.id } } })
  await runFormTasks(site.payload)
  expect(await left()).toBe(0)
})
