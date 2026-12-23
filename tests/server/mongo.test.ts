import { randomUUID } from 'node:crypto'
import type { PayloadRequest, Where } from 'payload'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRecord, deleteForms, getLiveForm, runFormTasks, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'
import { formMatches } from '../../src/server/access.js'
import { claim } from '../../src/server/locks.js'
import { contextOf } from '../../src/server/plugin.js'
import { createSite, databaseName, definition, key, relabeled, type Site } from './fixture.js'

/*
 * What only goes wrong on MongoDB. These run on the stand-in in `fakeMongo.ts`,
 * with Payload's own adapter. All other tests here run on a real MongoDB when
 * `MONGODB_URL` is set.
 */

type Id = number | string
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

// On this machine's own database too, as far as it answers alike.
describe.each(['fake', 'fake-replica', ...(process.env.MONGODB_URL?.startsWith('fake') ? [] : [databaseName]), ...(databaseName === 'mongoose' ? [] : [`${databaseName} with uuids`])])('a rule that asks about more than the form (%s)', (name) => {
  const mongo = name.startsWith('fake') ? name : undefined
  const onMongo = mongo !== undefined || name === 'mongoose'
  // Team A has a name and a city, B has only a name, C has neither, and D belongs to a city without a name.
  let rule: Where | boolean = false
  let by: 'manage' | 'overrides' | 'restricted' | 'manage alone' = 'manage'
  let site: Site
  const forms: Record<string, Id> = {}
  const log = vi.fn()
  beforeAll(async () => {
    const at = (who: typeof by, otherwise: boolean) => ({ req }: { req: PayloadRequest }) => (req.user?.collection !== 'users' ? false : by === who || (by === 'manage' && who === 'overrides') || (by === 'manage alone' && who === 'manage') ? rule : otherwise)
    const link = (name: string, relationTo: string, more: object = {}) => ({ name, type: 'relationship' as const, relationTo: relationTo as never, ...more })
    site = await createSite({
      submissions: { rateLimit: false }, access: { manage: at('manage', true), readRestricted: at('restricted', false) },
      overrides: { forms: (collection) => ({ ...collection, access: { ...collection.access, read: at('overrides', true), update: at('overrides', true) }, fields: [...collection.fields, link('team', 'teams'), link('others', 'teams', { hasMany: true }), { name: 'until', type: 'date' }, { name: 'size', type: 'number' }] }) },
    }, { mongo, uuid: name.endsWith('uuids'), collections: [{ slug: 'cities', fields: [{ name: 'name', type: 'text' }] }, { slug: 'teams', fields: [{ name: 'name', type: 'text' }, link('city', 'cities')] }] })
    site.payload.logger.error = log as never
    const make = async (collection: string, data: object) => (await site.payload.create({ collection, data, overrideAccess: true } as never) as { id: Id }).id
    const [rome, nameless] = [await make('cities', { name: 'Rome' }), await make('cities', {})]
    const teams = { A: await make('teams', { name: 'A', city: rome }), B: await make('teams', { name: 'B' }), C: await make('teams', {}), D: await make('teams', { name: 'D', city: nameless }) }
    const questions = [...definition.pages[0]!.questions, { id: 'health', type: 'shortText', label: 'Health', restricted: true }]
    for (const [name, team] of [...Object.entries(teams), ['none', undefined] as const]) {
      forms[name] = (await site.createForm({ title: name, team, others: team && [team], definition: { pages: [{ id: 'p', questions }] } })).id
      await site.submit(forms[name], { answers: { ...answers, health: 'Secret' } })
    }
  }, 60_000)
  afterEach(() => { log.mockClear() })
  const names = (ids: unknown[]) => Object.keys(forms).filter((name) => ids.includes(forms[name]))
  const see = async (path: string, link: string) => { const { status, body } = await site.request('GET', `${path}?limit=100&depth=0`, undefined, { as: site.tokens.editor }); return status === 403 ? [] : names(body.docs.map((doc: any) => doc[link])) }

  type Case = [string, Where, string[], boolean?]
  const onlyMongo: Case[] = [
    ['exists: false through one relationship', { 'team.name': { exists: false } }, ['C']],
    ['exists: true through one relationship', { 'team.name': { exists: true } }, ['A', 'B', 'D']],
    ['the other spelling', { team__name: { exists: false } }, ['C']],
    ['a relationship in a relationship', { 'team.city': { exists: false } }, ['B', 'C']],
    ['exists: false through two relationships', { 'team.city.name': { exists: false } }, ['D']],
    ['exists: true through two relationships', { 'team.city.name': { exists: true } }, ['A']],
    ['equals through two relationships', { 'team.city.name': { equals: 'Rome' } }, ['A']],
    ['a list of relationships', { 'others.name': { exists: false } }, ['C']],
    ['several operators on one path', { 'team.name': { exists: true, not_equals: 'A' } }, ['B', 'D']],
    ['and', { and: [{ 'team.name': { exists: true } }, { 'team.city': { exists: false } }] }, ['B']],
    ['or', { or: [{ 'team.name': { exists: false } }, { 'team.city.name': { exists: false } }] }, ['C', 'D']],
    ['and in or in and', { AND: [{ or: [{ and: [{ 'team.name': { exists: true } }, { 'team.city.name': { exists: false } }] }, { title: { equals: 'none' } }] }, { title: { not_equals: 'A' } }] }, ['D', 'none']],
    ['next to a field of the form', { 'team.name': { exists: false }, title: { equals: 'none' } }, []],
    ['a field that is not there', { 'team.nothing': { exists: false } }, [], true],
  ]
  const cases: Case[] = [
    ...(onMongo ? onlyMongo : []),
    ['its own relationship', { team: { exists: false } }, ['none']],
    ['an operator that is not one', { 'team.name': { not_exists: true } } as never, [], true],
    ['one on the form itself', { title: { not_exists: true } } as never, [], true],
    ['one that is not one next to one that is', { title: { not_exists: true, equals: 'A' } } as never, [], true],
    ['one that is not one in or', { or: [{ 'team.name': { not_exists: true } }, { title: { equals: 'B' } }] } as never, ['B'], true],
    ['no operator', { 'team.name': {} }, [], true],
    ['only a value', { title: 'A' } as never, [], true],
    ['a list that is missing', { title: { in: undefined } }, [], true],
    ['a list of its relationships that is missing', { team: { in: undefined } }, [], true],
    ['a missing list of what to leave out', { 'team.name': { not_in: undefined } }, [], true],
    ['an id that can’t be one', { team: { equals: 'x' } }, [], true],
    ['an id that can’t be one, in a list', { team: { in: ['x'] } }, [], true],
    ['anything but an id that can’t be one', { team: { not_equals: 'x' } }, [], true],
    ['an id that is missing', { team: { equals: undefined } }, [], true],
    ['an id that is missing, in a list', { team: { not_in: [undefined] } }, [], true],
    ['the id of what it points to', { 'team.id': { equals: 'x' } }, [], true],
    ['an id that can’t be one in or', { or: [{ id: { equals: 'x' } }, { title: { equals: 'B' } }] }, ['B'], true],
    ['a number that can’t be one', { size: { equals: NaN } }, [], true],
    ['a text for a number', { size: { equals: 'x' } }, [], true],
    ['a date that can’t be one', { until: { less_than: 'soon' } }, [], true],
    ['a text that is missing', { title: { not_equals: undefined } }, [], true],
    ['neither yes nor no', { team: { exists: undefined } }, [], true],
    ['nothing, on purpose', { team: { equals: null } }, ['none']],
    ['anything, on purpose', { team: { not_equals: null } }, ['A', 'B', 'C', 'D']],
    ['a condition as a value', { others: { contains: { name: { equals: 'A' } } } } as never, ['A']],
    ['a condition as a value, with an operator that is not one', { others: { contains: { name: { not_exists: true } } } } as never, [], true],
    ['a condition as a value, deeper', { others: { contains: { or: [{ name: { in: undefined } }, { name: { equals: 'A' } }] } } } as never, [], true],
    ['an empty condition as a value', { others: { contains: {} } } as never, [], true],
    ['anything but a condition as a value that can’t be read', { others: { not_equals: { name: { not_exists: true } } } } as never, [], true],
    ['one of none', { or: [] }, []],
    ['one of none, deeper', { and: [{ title: { equals: 'A' } }, { or: [] }] }, []],
    ['one of none, in or', { or: [{ or: [] }, { title: { equals: 'B' } }] }, ['B']],
    ['one of none, next to another condition', { or: [], title: { equals: 'A' } }, []],
    ['one of none, in a condition as a value', { others: { contains: { or: [] } } } as never, [], true],
    ['one of none, in anything but a condition as a value', { others: { not_equals: { or: [] } } } as never, [], true],
    ['all of none', { and: [] }, ['A', 'B', 'C', 'D', 'none']],
    ['all of none, in and', { and: [{ and: [] }, { title: { equals: 'A' } }] }, ['A']],
    ['nothing to look for', { others: { contains: [] } } as never, [], true],
    ['another operator after the first', { title: { not_equals: 'none', like: 'A', equals: 'B' } }, []],
    ['another operator after the first, through a relationship', { 'team.name': { not_equals: 'A', in: ['A', 'B'] } }, ['B']],
  ]
  // The SQL databases can't be asked for a condition as a value from what belongs to a form.
  it.each(cases.filter(([name]) => onMongo || name !== 'a condition as a value').flatMap(([name, where, wanted, logs]) => (['manage', 'overrides'] as const).map((from) => [from, name, where, wanted, logs] as const)))('from %s: %s', async (from, _, where, wanted, logs) => {
    [by, rule] = [from, where]
    // The responses, what was published, Payload's own history, and the forms themselves.
    for (const [path, link] of [['/form-responses', 'form'], ['/form-versions', 'form'], ['/forms/versions', 'parent'], ['/forms', 'id']] as const) expect([path, await see(path, link)]).toEqual([path, wanted])
    expect(log.mock.calls.some(([entry]) => /counts as not met/.test(entry.msg))).toBe(Boolean(logs))
    for (const [name, id] of Object.entries(forms)) {
      for (const route of ['insights', 'places']) expect([name, route, (await site.request('GET', `/forms/${id}/${route}`, undefined, { as: site.tokens.editor })).status]).toEqual([name, route, wanted.includes(name) ? 200 : 404])
      expect(await formMatches(contextOf(site.payload), site, id, where)).toBe(wanted.includes(name))
      expect(Boolean(await getLiveForm(site.payload, id, { where }))).toBe(wanted.includes(name))
    }
  })

  it.each(cases)('who sees restricted answers: %s', async (_, where, wanted) => {
    [by, rule] = ['restricted', where]
    const { body } = await site.request('GET', '/form-responses?limit=100&depth=0', undefined, { as: site.tokens.editor })
    expect(body.docs).toHaveLength(5)
    expect(names(body.docs.filter((doc: any) => doc.answers.health).map((doc: any) => doc.form))).toEqual(wanted)
    for (const [name, id] of Object.entries(forms)) {
      const { withheld } = (await site.request('GET', `/forms/${id}/insights`, undefined, { as: site.tokens.editor })).body
      expect([name, withheld.questions]).toEqual([name, wanted.includes(name) ? [] : ['health']])
    }
  })

  it.runIf(onMongo)('changes, moves and deletions', async () => {
    const as = { as: site.tokens.editor }
    const teamOf = async (name: string) => ((await site.payload.findByID({ collection: 'forms', id: forms[name], depth: 0, overrideAccess: true } as never)) as any).team as Id
    const [a, c] = [await teamOf('A'), await teamOf('C')]
    for (const from of ['manage', 'overrides'] as const) {
      [by, rule] = [from, { 'team.name': { exists: false } }]
      const change = async (name: string, data: object) => (await site.request('PATCH', `/forms/${forms[name]}?depth=0`, { ...data, _status: 'published' }, as)).status
      expect(await change('A', { title: 'Mine' })).toBe(403)
      expect(await change('C', { title: 'C' })).toBe(200)
      expect(await change('C', { team: a })).toBe(403)
    }
    // Someone else prepared a move as a draft. Publishing is what makes it count.
    const prepare = () => site.payload.update({ collection: 'forms', id: forms.C, draft: true, data: { team: a, _status: 'draft' }, overrideAccess: true } as never)
    const publish = async () => (await site.request('PATCH', `/forms/${forms.C}?depth=0`, { title: 'C', _status: 'published' }, as)).status
    for (const [from, status] of [['manage alone', 403], ['manage', 200]] as const) {
      by = from
      await prepare()
      expect(await publish()).toBe(status)
      // Payload doesn't show them that draft, so they publish the live form as it is.
      expect(await teamOf('C')).toBe(c)
    }
    const before = (await all(site, 'form-responses')).length
    expect(await deleteForms(site.payload, { where: { 'team.name': { not_exists: true } } as never })).toEqual({ forms: 0, responses: 0 })
    expect(await all(site, 'form-responses')).toHaveLength(before)
    expect(await deleteForms(site.payload, { where: { 'team.city.name': { exists: false } } })).toEqual({ forms: 1, responses: 1 })
    expect(names((await all(site, 'forms')).map(({ id }) => id))).toEqual(['A', 'B', 'C', 'none'])
  })
})

it.each(['fake', 'fake-replica', undefined] as const)('who can be given a response, by the site’s own rule for its users (%s)', async (mongo) => {
  let rule: object = {}
  const site = await createSite({}, { mongo, collections: [{ slug: 'teams', fields: [{ name: 'name', type: 'text' }] }], plugins: [(config) => ({ ...config, collections: config.collections!.map((collection) => (collection.slug === 'users' ? { ...collection, access: { read: ({ req }) => (req.user ? rule as never : false) }, fields: [{ name: 'team', type: 'relationship', relationTo: 'teams' as never }] } : collection)) })] })
  const team = await site.payload.create({ collection: 'teams', data: { name: 'A' }, overrideAccess: true } as never) as { id: Id }
  const other = await site.payload.create({ collection: 'users', data: { email: 'other@example.com', password: 'test-password', team: team.id }, overrideAccess: true } as never) as { id: Id }
  const { id } = await site.createForm()
  await site.submit(id, { answers })
  const [response] = await all(site, 'form-responses')
  const assign = async (where: object) => { rule = where; return (await site.request('PATCH', `/form-responses/${response.id}?depth=0`, { assignee: other.id }, { as: site.tokens.editor })).status }
  for (const where of [{ 'team.name': { exists: false } }, { 'team.name': { not_exists: true } }, { team: { in: undefined } }]) expect([where, await assign(where)]).toEqual([where, 400])
  expect(await assign({ 'team.name': { exists: true } })).toBe(200)
})

it('counts everyone who opens a form at the same moment, the first ones too', async () => {
  const site = await createSite({ submissions: { rateLimit: false } }, { mongo: 'fake-replica' })
  const { id } = await site.createForm()
  // A server further away: whoever is first isn't done yet when the others try.
  const real = site.payload.db.commitTransaction
  vi.spyOn(site.payload.db, 'commitTransaction').mockImplementation(async (id) => { await new Promise((done) => setTimeout(done, 50)); return real.call(site.payload.db, id) })
  const opened = await Promise.all(Array.from({ length: 10 }, () => site.request('POST', `/forms/${id}/progress`, { version: 1, opened: true })))
  expect(opened.map(({ status }) => status)).toEqual(Array(10).fill(200))
  expect((await all(site, 'form-counts')).map(({ what, total }) => [what, total])).toEqual([['opened', 10]])
})

describe('a site’s own records, stored with the response', () => {
  type Save = NonNullable<NonNullable<FormsPluginOptions['submissions']>['save']>
  type Args = Parameters<Save>[0]
  const save = vi.fn<Save>()
  beforeEach(() => { save.mockReset() })
  const store = async ({ req, response }: Args) => { await req.payload.create({ collection: 'leads', data: { email: response.answers.email, response: String(response.id) }, req, overrideAccess: true } as never) }
  /** One document that everyone changes. */
  const count = async ({ req }: Args) => {
    const [tally] = (await req.payload.find({ collection: 'tallies', req, overrideAccess: true } as never)).docs as any[]
    await req.payload.update({ collection: 'tallies', id: tally.id, data: { total: tally.total + 1 }, req, overrideAccess: true } as never)
  }
  const open = async (mongo: 'fake' | 'fake-replica' | 'fake-strict' = 'fake-replica') => {
    const site = await createSite({ submissions: { rateLimit: false, save } }, { mongo, collections: [{ slug: 'leads', fields: [{ name: 'email', type: 'text', unique: true }, { name: 'response', type: 'text' }] }, { slug: 'tallies', fields: [{ name: 'total', type: 'number' }] }] })
    await site.payload.create({ collection: 'tallies', data: { total: 0 }, overrideAccess: true } as never)
    site.payload.sendEmail = vi.fn() as never
    return site
  }
  const send = (site: Site, id: Id, email: string, more: object = {}) => site.submit(id, { answers: { email }, ...more })
  const stored = async (site: Site) => { const [responses, leads] = [await all(site, 'form-responses'), await all(site, 'leads')]; expect(leads.map(({ response }) => response).sort()).toEqual(responses.map(({ id }) => id).sort()); return leads.length }
  const total = async (site: Site) => (await all(site, 'tallies'))[0].total

  it('ten people for five places', async () => {
    const site = await open()
    save.mockImplementation(async (args) => { await store(args); await count(args) })
    const { id } = await site.createForm({ definition: limited(5), followUps: [{ id: 'mail', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hi' }] })
    const replies = await Promise.all(Array.from({ length: 10 }, (_, at) => send(site, id, `${at}@example.com`)))
    expect(replies.map(({ body }) => body.booking ?? body.error).sort()).toEqual([...Array(5).fill('confirmed'), ...Array(5).fill('full')])
    expect([await stored(site), await total(site), (await all(site, 'form-deliveries')).length]).toEqual([5, 5, 5])
    expect(Object.keys((await all(site, 'form-places'))[0].ledger.taken)).toHaveLength(5)
    expect((await all(site, 'form-counts')).find(({ what }) => what === 'sent').total).toBe(5)
  })

  it('ten people for a form that can’t be full, whose records get in each other’s way', async () => {
    const site = await open()
    save.mockImplementation(async (args) => { await store(args); await count(args) })
    const { id } = await site.createForm()
    expect((await Promise.all(Array.from({ length: 10 }, (_, at) => send(site, id, `${at}@example.com`)))).map(({ status }) => status)).toEqual(Array(10).fill(200))
    expect([await stored(site), await total(site)]).toEqual([10, 10])
  })

  it.each([['with places', limited(5)], ['without', definition]])('three copies of one request, %s', async (_, form) => {
    const site = await open()
    save.mockImplementation(store)
    const { id } = await site.createForm({ definition: form })
    const same = { key: key() }
    expect((await Promise.all([1, 2, 3].map(() => send(site, id, 'a@example.com', same)))).map(({ status }) => status)).toEqual([200, 200, 200])
    expect(await stored(site)).toBe(1)
  })

  it('hands on the answers as they were sent, also when it runs again', async () => {
    const site = await open()
    save.mockImplementation(async (args) => { args.response.answers.email += '!'; await store(args); await count(args) })
    const { id } = await site.createForm()
    await Promise.all([1, 2, 3].map((at) => send(site, id, `${at}@example.com`)))
    expect(save.mock.calls.length).toBeGreaterThan(3)
    expect((await all(site, 'leads')).map(({ email }) => email).sort()).toEqual(['1@example.com!', '2@example.com!', '3@example.com!'])
    expect((await all(site, 'form-responses')).map((response) => response.answers.email).sort()).toEqual(['1@example.com', '2@example.com', '3@example.com'])
  })

  /** Someone else writes to the document that `save` is about to change. */
  const meddle = async (site: Site) => { await site.payload.db.updateOne({ collection: 'tallies', where: {}, data: { total: 5 } } as never) }
  const hiding: [string, Save][] = [
    ['goes on', async (args) => { await count(args).catch(() => {}) }],
    ['blames the answer', async (args) => { try { await count(args) } catch { return { email: { code: 'taken' } } } }],
    ['asks the database itself', async ({ req }) => { await req.payload.db.updateOne({ collection: 'tallies', where: {}, data: { total: 6 }, req } as never).catch(() => {}) }],
  ]
  it.each(hiding)('begins again when `save` hid that someone else was faster, and %s', async (_, run) => {
    const site = await open()
    save.mockImplementationOnce(async (args) => { await meddle(site); return run(args) }).mockImplementation(run)
    const { id } = await site.createForm()
    expect((await send(site, id, 'a@example.com')).status).toBe(200)
    expect([save.mock.calls.length, await total(site)]).toEqual([2, 6])
    expect(await all(site, 'form-responses')).toHaveLength(1)
  })

  it('gives up soon when nobody else is in the way', async () => {
    const site = await open()
    const { id } = await site.createForm()
    save.mockImplementation(store)
    await send(site, id, 'a@example.com')
    for (const [run, status, times] of [[store, 503, 1], [async (args) => { await store(args).catch(() => {}) }, 503, 3], [async (args) => { try { await store(args) } catch { return { email: { code: 'taken' } } } }, 422, 3], [() => ({ email: { code: 'no' } }), 422, 1]] as [Save, number, number][]) {
      save.mockClear()
      save.mockImplementation(run)
      expect([(await send(site, id, 'a@example.com')).status, save.mock.calls.length]).toEqual([status, times])
    }
    expect(await stored(site)).toBe(1)
  })

  it('does one thing after the other', async () => {
    const site = await open('fake-strict')
    save.mockImplementation(async (args) => { await store(args); await count(args) })
    const { id } = await site.createForm({ definition: limited(5), followUps: [1, 2].map((at) => ({ id: `mail-${at}`, type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hi' })) })
    expect((await send(site, id, 'a@example.com')).body).toEqual({ ok: true, booking: 'confirmed' })
    expect([await stored(site), (await all(site, 'form-deliveries')).length]).toEqual([1, 2])
  })

  it('needs a replica set, and says so before anyone comes', async () => {
    await expect(open('fake')).rejects.toThrow(/needs a database with transactions.*MongoDB.*`replicaSet=/)
  })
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

  it('an action does one thing after the other', async () => {
    const people = { slug: 'people', fields: [{ name: 'email', type: 'text' as const }] }
    const site = await createSite({ followUps: { actions: [createRecord({ name: 'person', label: 'x', collection: 'people' as never, fields: [{ name: 'email', label: 'Email' }] })] } }, { mongo: 'fake-strict', collections: [people] })
    const { id } = await site.createForm({ followUps: [{ id: 'f', type: 'action', action: 'person', inputs: { email: 'email' } }] })
    await site.submit(id, { answers })
    expect(await all(site, 'form-deliveries')).toMatchObject([{ status: 'sent', attempts: 1 }])
    expect(await all(site, 'people')).toHaveLength(1)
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
