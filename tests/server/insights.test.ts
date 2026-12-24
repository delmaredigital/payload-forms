import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runFormTasks, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'
import type { Insights } from '../../src/server/insights.js'
import { withoutWithheld } from '../../src/server/insights.js'
import { createSummary, describe as describeNumbers } from '../../src/server/summary.js'
import { createQuestionTypes } from '../../src/core/index.js'
import { revealing } from '../../src/server/restricted.js'
import { canHaveTransactions, createSite, type Site } from './fixture.js'

type Id = number | string
const choices = (...ids: string[]) => ({ choices: ids.map((id) => ({ id, label: id.toUpperCase() })) })
const definition: FormDefinition = {
  welcome: { title: 'Hi' },
  pages: [
    { id: 'one', questions: [{ id: 'name', type: 'shortText', label: 'Name' }, { id: 'meal', type: 'radio', label: 'Meal', settings: choices('soup', 'stew') }] },
    { id: 'two', showWhen: { match: 'all', conditions: [{ question: 'meal', operator: 'is', value: 'soup' }] }, questions: [{ id: 'stars', type: 'rating', label: 'Stars' }] },
    { id: 'three', questions: [{ id: 'extras', type: 'checkboxes', label: 'Extras', settings: choices('a', 'b') }, { id: 'ok', type: 'checkbox', label: 'OK' }, { id: 'day', type: 'date', label: 'Day' }] },
  ],
}
const today = new Date().toISOString().slice(0, 10)
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
const open = { submissions: { rateLimit: false } } satisfies FormsPluginOptions
const tools = (site: Site) => ({
  tell: async (form: Id, body: object, headers?: Record<string, string>) => (await site.request('POST', `/forms/${form}/progress`, { version: 1, ...body }, { headers })).status,
  see: async (form: Id, query = '', as = site.tokens.editor) => { const { status, body } = await site.request('GET', `/forms/${form}/insights${query}`, undefined, { as }); expect(status).toBe(200); return body as Insights },
  counts: async (form?: Id) => (await site.payload.find({ collection: 'form-counts', pagination: false, sort: 'id', overrideAccess: true, ...(form !== undefined && { where: { form: { equals: String(form) } } }) } as never)).docs as unknown as { id: string; day: string; what: string; version: number; total: number }[],
  /** Moves a response or everything that was counted to another day. */
  backdate: async (id: Id, days: number) => { await site.payload.db.updateOne({ collection: 'form-responses', id, data: { createdAt: `${daysAgo(days)}T12:00:00.000Z` } } as never) },
  responses: async (form: Id) => (await site.payload.find({ collection: 'form-responses', where: { form: { equals: form } }, pagination: false, sort: 'id', overrideAccess: true } as never)).docs as unknown as { id: Id }[],
})

// A visitor waits for the count for a second at most, and then it goes on by itself. Here everything has to be counted before we look, also on a busy machine.
const { setTimeout: later } = globalThis
beforeAll(() => { vi.stubGlobal('setTimeout', Object.assign((work: () => void, wait?: number, ...more: []) => later(work, wait === 1000 ? 25_000 : wait, ...more), later)) })
afterAll(() => { vi.unstubAllGlobals() })

describe('counting visits', () => {
  let site: Site
  beforeAll(async () => { site = await createSite(open) })

  it('says on which page people stop, also when a rule skips one', async () => {
    const { tell, see } = tools(site)
    const { id } = await site.createForm({ definition })
    const steps = async (...pages: string[]) => { for (const [index, page] of pages.entries()) expect(await tell(id, { page, ...(index ? { from: pages[index - 1] } : { opened: true }), ...(index === 1 && { started: true }) })).toBe(200) }
    await steps('welcome')
    await steps('welcome', 'one')
    await steps('welcome', 'one', 'two')
    await steps('welcome', 'one', 'three')
    await steps('welcome', 'one', 'three')
    // The last page of someone who sends the form isn't where they stopped.
    expect((await site.submit(id, { answers: { name: 'Ada', meal: 'stew' }, counted: true })).body).toEqual({ ok: true })
    const { visits, pages, from } = await see(id)
    expect(from).toBe(daysAgo(29))
    expect(visits).toEqual({ from: today, opened: 5, started: 4, sent: 1, deleted: 0, before: 0 })
    expect(pages).toEqual({ since: null, list: [
      { id: 'welcome', reached: 5, stopped: 1 }, { id: 'one', reached: 4, stopped: 1 }, { id: 'two', reached: 1, stopped: 1 }, { id: 'three', reached: 2, stopped: 1 },
    ] })
  })

  it('loses nobody when many come at once, whether they are the first today or not', async () => {
    const { tell, counts } = tools(site)
    const { id } = await site.createForm({ definition })
    for (const round of [1, 2]) {
      const all = await Promise.all(Array.from({ length: 25 }, () => tell(id, { opened: true, page: 'welcome' })))
      expect(new Set(all)).toEqual(new Set([200]))
      expect((await counts(id)).map(({ what, total }) => [what, total])).toEqual([['opened', round * 25], ['reached:welcome', round * 25]])
    }
  })

  it('knows whom to believe: browsers that said nothing before don’t hide those who stopped', async () => {
    const { tell, see } = tools(site)
    const { id } = await site.createForm({ definition })
    for (let index = 0; index < 3; index++) await tell(id, { opened: true, page: 'three' })
    for (let index = 0; index < 2; index++) await site.submit(id, { answers: { name: 'Ada', meal: 'stew' } })
    expect((await see(id)).pages.list.find((page) => page.id === 'three')).toEqual({ id: 'three', reached: 3, stopped: 3 })
    // Back to an earlier page and on from there, to one they had seen.
    expect(await tell(id, { from: 'three' })).toBe(200)
    expect((await see(id)).pages.list.find((page) => page.id === 'three')).toEqual({ id: 'three', reached: 3, stopped: 2 })
  })

  it('stores nothing about who it was, and when only as a day', async () => {
    const { tell, counts } = tools(site)
    const { id } = await site.createForm({ definition })
    await tell(id, { opened: true }, { 'x-forwarded-for': '203.0.113.9', cookie: 'a=b', 'user-agent': 'Browser' })
    expect(await counts(id)).toEqual([{ id: `${id}:1:${today}:opened`, form: String(id), version: 1, day: today, what: 'opened', total: 1 }])
  })

  it('takes only what the published form has', async () => {
    const { tell, counts } = tools(site)
    const { id } = await site.createForm({ definition })
    for (const body of [{ page: 'four' }, { page: '__proto__' }, { page: 'reached:one' }, { page: { id: 'one' } }, { page: 'x'.repeat(2000) }]) expect(await tell(id, body)).toBe(400)
    for (const version of [0, 2, -1]) expect(await tell(id, { version, opened: true })).toBe(409)
    expect(await tell(id, { version: '1', opened: true })).toBe(400)
    expect((await site.request('POST', `/forms/${id}/progress`, undefined, { raw: '{"version":1,"opened":true}', headers: { 'content-type': 'text/plain' } })).status).toBe(400)
    for (const form of ['999999', 'x y']) expect(await tell(form, { opened: true })).toBe(404)
    expect(await counts(id)).toEqual([])
    // Someone can come from a page that is gone by now.
    expect(await tell(id, { page: 'one', from: 'gone' })).toBe(200)
    expect((await counts(id)).map(({ what }) => what)).toEqual(['reached:one'])
  })

  it('leaves out drafts, templates, closed forms and those who may not answer', async () => {
    const { tell } = tools(site)
    const of = async (data: object) => tell((await site.createForm({ definition, ...data })).id, { opened: true })
    expect([await of({ _status: 'draft' }), await of({ template: true }), await of({ acceptingResponses: false })]).toEqual([404, 404, 409])
    const template = await site.createForm({ definition, template: true })
    expect((await site.request('GET', `/forms/${template.id}/live`)).body).not.toHaveProperty('insights')
    await site.submit(template.id, { answers: {} })
    expect(await tools(site).counts(template.id)).toEqual([])
    const shut = await createSite({ access: { respond: () => false } })
    expect(await tools(shut).tell((await shut.createForm()).id, { opened: true })).toBe(403)
  })

  it('is gone with the form, and after a bit more than a year', async () => {
    const { tell, counts } = tools(site)
    const { id } = await site.createForm({ definition })
    const old = async () => { await site.payload.create({ collection: 'form-counts', data: { id: `${id}:1:${daysAgo(401)}:opened`, form: String(id), version: 1, day: daysAgo(401), what: 'opened', total: 3 }, overrideAccess: true } as never) }
    await old()
    await tell(id, { opened: true })
    expect((await counts(id)).map(({ day }) => day)).toEqual([today])
    await old()
    await runFormTasks(site.payload)
    expect(await counts(id)).toHaveLength(1)
    await site.payload.delete({ collection: 'forms', id, overrideAccess: true } as never)
    expect(await counts(id)).toEqual([])
  })

  it('can be turned off', async () => {
    const off = await createSite({ insights: false })
    const { id } = await off.createForm()
    expect(off.config.collections.map(({ slug }) => slug)).not.toContain('form-counts')
    expect((await off.request('GET', `/forms/${id}/live`)).body).not.toHaveProperty('insights')
    expect((await off.submit(id, { answers: { email: 'a@example.com' } })).body).toEqual({ ok: true })
    expect((await off.request('GET', `/forms/${id}/insights`, undefined, { as: off.tokens.editor })).status).toBe(404)
    expect((await runFormTasks(off.payload)).failed).toBe(0)
  })

  it('takes as many visits from one address as responses, and never keeps the address', async () => {
    const hit = vi.fn((_: string, __: number) => ++hits)
    let hits = 0
    const limited = await createSite({ submissions: { rateLimit: { max: 2, store: { hit } } } })
    const { tell, counts } = tools(limited)
    const { id } = await limited.createForm()
    const from = { 'x-forwarded-for': '203.0.113.9' }
    const all: number[] = []
    // One page: two visits can say three things each.
    for (let index = 0; index < 8; index++) all.push(await tell(id, { opened: true }, from))
    expect(all).toEqual([200, 200, 200, 200, 200, 200, 429, 429])
    expect((await counts(id))[0]!.total).toBe(6)
    expect(JSON.stringify(hit.mock.calls)).not.toContain('203.0.113.9')
  })
})

describe('counting on SQLite with transactions', () => {
  it.skipIf(!canHaveTransactions)('never costs a response', async () => {
    // Not `count` without a `where`: Payload can't do that in a transaction on MongoDB.
    const save = async ({ req }: { req: any }) => { await req.payload.count({ collection: 'users', where: { email: { exists: true } }, req, overrideAccess: true }) }
    const site = await createSite({ submissions: { rateLimit: false, save } }, { transactions: true })
    const { tell, see } = tools(site)
    const { id } = await site.createForm({ definition })
    const all = await Promise.all(Array.from({ length: 30 }, async (_, index) => {
      const seen = await Promise.all([tell(id, { opened: true, page: 'welcome' }), tell(id, { started: true, page: 'one', from: 'welcome' })])
      return [...seen, (await site.submit(id, { answers: { name: `Person ${index}`, meal: 'stew' }, counted: true })).status]
    }))
    expect(new Set(all.flat())).toEqual(new Set([200]))
    expect((await see(id)).visits).toMatchObject({ opened: 30, started: 30, sent: 30, deleted: 0 })
  })
})

describe('insights', () => {
  let site: Site
  beforeAll(async () => { site = await createSite(open) })

  it('add up the answers to each question', async () => {
    const { see, responses, backdate } = tools(site)
    const { id } = await site.createForm({ definition })
    const send = async (answers: object) => expect((await site.submit(id, { answers })).body).toEqual({ ok: true })
    await send({ name: 'Ada', meal: 'soup', stars: 5, extras: ['a', 'b'], ok: true, day: '2026-02-01' })
    await send({ meal: 'soup', stars: 2, extras: ['b'], day: '2026-01-01' })
    await send({ meal: 'stew' })
    await send({ name: 'Old', meal: 'stew' })
    await backdate((await responses(id)).at(-1)!.id, 40)
    const { answers } = await see(id)
    expect(answers).toMatchObject({ total: 3, read: 3, unreadable: 0 })
    expect(answers.questions).toEqual([
      { id: 'name', asked: 3, answered: 1 },
      { id: 'meal', asked: 3, answered: 3, picks: [['soup', 2], ['stew', 1]] },
      { id: 'stars', asked: 3, answered: 2, numbers: { average: 3.5, median: 3.5, low: 2, high: 5, bars: [{ from: 2, to: 2, count: 1 }, { from: 5, to: 5, count: 1 }] } },
      { id: 'extras', asked: 3, answered: 2, picks: [['b', 2], ['a', 1]] },
      { id: 'ok', asked: 3, answered: 3, picks: [['false', 2], ['true', 1]] },
      { id: 'day', asked: 3, answered: 2, dates: { first: '2026-01-01', last: '2026-02-01' } },
    ])
    expect((await see(id, '?days=90')).answers.total).toBe(4)
    // Only the periods there are.
    expect((await see(id, '?days=100000')).from).toBe(daysAgo(29))
  })

  it('say what isn’t in the numbers: deleted responses, and those from before counting began', async () => {
    const { see, responses, backdate, tell } = tools(site)
    const { id } = await site.createForm({ definition })
    for (let index = 0; index < 4; index++) await site.submit(id, { answers: {} })
    await tell(id, { opened: true })
    const [first, second] = await responses(id)
    await site.payload.delete({ collection: 'form-responses', id: first!.id, overrideAccess: true } as never)
    expect((await see(id)).visits).toMatchObject({ sent: 3, deleted: 1, before: 0 })
    await backdate(second!.id, 3)
    expect((await see(id)).visits).toMatchObject({ from: today, sent: 2, before: 1 })
    expect((await see(id)).answers.total).toBe(3)
  })

  it('count canceled responses as sent', async () => {
    const { see } = tools(site)
    const { id } = await site.createForm({ definition: { ...definition, places: { max: 1, waitingList: true } } })
    for (let index = 0; index < 2; index++) expect((await site.submit(id, { answers: { meal: 'stew' } })).status).toBe(200)
    const [one] = await tools(site).responses(id)
    expect((await site.request('POST', `/form-responses/${one!.id}/place`, { booking: 'canceled' }, { as: site.tokens.editor })).status).toBe(200)
    const { visits, answers } = await see(id)
    expect([visits.sent, answers.total]).toEqual([2, 2])
  })

  it('go on over new wording, and start again when the pages change', async () => {
    const { tell, see } = tools(site)
    const { id } = await site.createForm({ definition })
    const publish = (definition: FormDefinition) => site.payload.update({ collection: 'forms', id, data: { definition, _status: 'published' }, overrideAccess: true } as never)
    await tell(id, { opened: true, page: 'welcome' })
    await site.submit(id, { answers: { name: '5', meal: 'stew' } })
    const reworded = structuredClone(definition)
    reworded.pages[0]!.questions[1]!.settings = choices('soup')
    await publish(reworded)
    // Someone who opened it before the change.
    expect(await tell(id, { version: 1, page: 'one', from: 'welcome' })).toBe(200)
    expect((await see(id)).pages).toMatchObject({ since: null, list: [{ id: 'welcome', reached: 1, stopped: 0 }, { id: 'one', reached: 1, stopped: 1 }, {}, {}] })
    // What was picked before stays, and answers to what is now another kind of question don't count.
    const other = structuredClone(reworded)
    other.pages.pop()
    other.pages[0]!.questions[0] = { id: 'name', type: 'number', label: 'How many?' }
    await publish(other)
    await tell(id, { version: 3, page: 'one' })
    await site.submit(id, { version: 3, answers: { name: 7 }, counted: true })
    const { pages, answers, visits } = await see(id)
    expect(pages).toEqual({ since: today, list: [{ id: 'welcome', reached: 0, stopped: 0 }, { id: 'one', reached: 1, stopped: 0 }, { id: 'two', reached: 0, stopped: 0 }] })
    expect(visits.opened).toBe(1)
    expect(answers.questions.find(({ id }) => id === 'name')).toMatchObject({ asked: 1, answered: 1, numbers: { average: 7 } })
    expect(answers.questions.find(({ id }) => id === 'meal')).toMatchObject({ asked: 2, picks: [['stew', 1]] })
  })

  it('read many responses in parts, the newest first', async () => {
    const { see } = tools(site)
    const { id } = await site.createForm({ definition })
    const { docs: [version] } = await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, overrideAccess: true } as never)
    // Many at the same moment, so the order can't come from the time alone.
    const row = (index: number) => ({ id: `r-${String(index).padStart(5, '0')}`, form: id, version: version!.id, answers: { meal: index < 20 ? 'soup' : 'stew' }, key: `k-${index}`, status: 'new', restricted: [], createdAt: `${today}T00:00:${index < 20 ? '01' : '02'}.000Z`, updatedAt: `${today}T00:00:02.000Z` })
    for (let from = 0; from < 5020; from += 20) await Promise.all(Array.from({ length: 20 }, (_, index) => site.payload.db.create({ collection: 'form-responses', data: row(from + index) } as never)))
    const found = vi.spyOn(site.payload, 'find')
    const { answers } = await see(id)
    const read = found.mock.calls.filter(([{ collection }]) => collection === 'form-responses')
    found.mockRestore()
    expect(Math.max(...read.map(([{ limit }]) => limit!))).toBe(500)
    expect(read).toHaveLength(10)
    expect(answers).toMatchObject({ total: 5020, read: 5000 })
    expect(answers.questions.find(({ id }) => id === 'meal')).toMatchObject({ asked: 5000, picks: [['stew', 5000]] })
  }, 120_000)

  it('are closed to everyone who can’t read the responses', async () => {
    const { id } = await site.createForm({ definition })
    expect((await site.request('GET', `/forms/${id}/insights`)).status).toBe(403)
    expect((await site.request('GET', `/forms/${id}/insights`, undefined, { as: site.tokens.customer })).status).toBe(403)
    expect((await site.request('GET', '/forms/999999/insights', undefined, { as: site.tokens.editor })).status).toBe(404)
    expect((await site.request('GET', '/form-counts', undefined, { as: site.tokens.editor })).status).toBe(403)
    expect((await site.request('POST', '/form-counts', { id: 'x' }, { as: site.tokens.editor })).status).toBe(403)
  })

  it('stay closed under a site’s own rule while there are no responses to ask it about', async () => {
    const site = await createSite({ ...open, overrides: { responses: (collection) => ({ ...collection, access: { ...collection.access, read: () => ({ 'form.title': { equals: 'Mine' } }) } }) } })
    const { id } = await site.createForm({ definition, title: 'Theirs' })
    await tools(site).tell(id, { opened: true })
    const status = async () => (await site.request('GET', `/forms/${id}/insights`, undefined, { as: site.tokens.editor })).status
    expect(await status()).toBe(404)
    await site.submit(id, { answers: { name: 'Ada', meal: 'stew' } })
    expect(await status()).toBe(404)
    // Without a rule of its own, an empty form is no secret.
    const plain = await createSite(open)
    expect((await tools(plain).see((await plain.createForm({ definition })).id)).answers.total).toBe(0)
  })

  it('follow a site’s own rule for responses, and forms that everyone may read', async () => {
    const own = await createSite({
      ...open,
      overrides: {
        forms: (forms) => ({ ...forms, access: { ...forms.access, read: () => true } }),
        responses: (responses) => ({ ...responses, access: { ...responses.access, read: ({ req }) => (req.user?.collection === 'users' ? { status: { equals: 'done' } } : false) } }),
      },
    })
    const { see, responses } = tools(own)
    const { id } = await own.createForm({ definition })
    expect((await own.request('GET', `/forms/${id}/insights`, undefined, { as: own.tokens.customer })).status).toBe(403)
    await own.submit(id, { answers: { meal: 'soup' } })
    await own.submit(id, { answers: { meal: 'stew' } })
    expect((await own.request('GET', `/forms/${id}/insights`, undefined, { as: own.tokens.editor })).status).toBe(404)
    await own.payload.update({ collection: 'form-responses', id: (await responses(id))[1]!.id, data: { status: 'done' }, overrideAccess: true } as never)
    const { visits, answers, partial } = await see(id)
    expect(partial).toBe(true)
    expect(visits).toMatchObject({ sent: 1, deleted: 0 })
    expect(answers.questions.find(({ id }) => id === 'meal')).toMatchObject({ picks: [['stew', 1]] })
  })
})

describe.each([['as they are', undefined], ['encrypted', true]])('insights and restricted answers, stored %s', (_, encrypt) => {
  const secret: FormDefinition = { pages: [
    { id: 'one', questions: [{ id: 'meal', type: 'radio', label: 'Meal', settings: choices('soup', 'stew') }, { id: 'ill', type: 'radio', label: 'Ill?', restricted: true, settings: choices('yes', 'no') }] },
    { id: 'two', showWhen: { match: 'all', conditions: [{ question: 'ill', operator: 'is', value: 'yes' }] }, questions: [{ id: 'since', type: 'number', label: 'Since when?' }] },
    { id: 'three', questions: [{ id: 'note', type: 'shortText', label: 'Note' }] },
  ] }
  it('tell nobody more than they may see', async () => {
    const site = await createSite({ ...open, responses: { encrypt }, access: { readRestricted: ({ req }) => (req.user as { email?: string } | null)?.email === 'lead@example.com' } })
    const data = { email: 'lead@example.com', password: 'test-password' }
    await site.payload.create({ collection: 'users', data, overrideAccess: true } as never)
    const lead = (await site.payload.login({ collection: 'users', data } as never) as { token: string }).token
    const { see, tell } = tools(site)
    const { id } = await site.createForm({ definition: secret })
    // Someone who stops on the restricted page.
    await tell(id, { opened: true, page: 'one' })
    await tell(id, { page: 'two', from: 'one' })
    await tell(id, { opened: true, page: 'one' })
    await tell(id, { started: true, page: 'two', from: 'one' })
    await tell(id, { page: 'three', from: 'two' })
    await site.submit(id, { answers: { meal: 'soup', ill: 'yes', since: 1987 }, counted: true })
    const all = await see(id, '', lead)
    expect(all.pages.list).toEqual([{ id: 'one', reached: 2, stopped: 0 }, { id: 'two', reached: 2, stopped: 1 }, { id: 'three', reached: 1, stopped: 0 }])
    expect(all.withheld).toEqual({ pages: [], questions: [] })
    expect(all.answers.questions.find(({ id }) => id === 'ill')).toMatchObject({ picks: [['yes', 1]] })
    const some = await see(id)
    expect(some.withheld).toEqual({ pages: ['two'], questions: ['ill', 'since'] })
    // Nothing is missing between the pages, which would be how many said yes and stopped.
    expect(some.pages.list).toEqual([{ id: 'one', reached: 2, stopped: 1, merged: true }, { id: 'three', reached: 1, stopped: 0 }])
    expect(some.answers.questions).toEqual([{ id: 'meal', asked: 1, answered: 1, picks: [['soup', 1]] }, { id: 'note', asked: 1, answered: 0 }])
    expect(JSON.stringify(some)).not.toMatch(/1987|yes/)
    // Also after nobody restricts it anymore: what was sent before stays hidden.
    const opened = structuredClone(secret)
    delete opened.pages[0]!.questions[1]!.restricted
    await site.payload.update({ collection: 'forms', id, data: { definition: opened, _status: 'published' }, overrideAccess: true } as never)
    expect((await see(id)).withheld.questions).toEqual(['ill', 'since'])
  })

  it.runIf(encrypt)('say how many can’t be read with the current key', async () => {
    const site = await createSite({ ...open, responses: { encrypt } })
    const { id } = await site.createForm({ definition })
    for (let index = 0; index < 2; index++) await site.submit(id, { answers: { meal: 'soup' } })
    const [one] = await tools(site).responses(id)
    await site.payload.db.updateOne({ collection: 'form-responses', id: one!.id, data: { answers: { encrypted: 'v1.AAAA' } } } as never)
    expect((await tools(site).see(id)).answers).toMatchObject({ total: 2, read: 2, unreadable: 1 })
  })
})

describe('what reveals a restricted answer', () => {
  it('is everything that is only shown because of it', () => {
    const when = (question: string) => ({ showWhen: { match: 'all' as const, conditions: [{ question, operator: 'answered' as const }] } })
    const text = (id: string, rest = {}) => ({ id, type: 'shortText', label: id, ...rest })
    expect(revealing({ pages: [
      { id: 'a', questions: [text('open'), text('secret')] },
      { id: 'b', questions: [text('b1', when('secret')), text('b2', when('open'))] },
      { id: 'c', questions: [text('c1', when('b1'))] },
      { id: 'd', ...when('open'), questions: [text('d1')] },
    ] }, ['secret'])).toEqual({ pages: ['b', 'c'], questions: ['secret', 'b1', 'c1'] })
    // A question for everybody makes a page say nothing, unless nobody sees that question.
    const page = (...questions: object[]) => ({ pages: [{ id: 'a', questions: [text('secret')] }, { id: 'b', questions }] }) as FormDefinition
    expect(revealing(page(text('b1', when('secret')), text('b2')), ['secret']).pages).toEqual([])
    expect(revealing(page(text('b1', when('secret')), text('b2', { link: 'b2', hidden: true })), ['secret']).pages).toEqual(['b'])
    expect(revealing(page(text('b1'), text('b2', { ...when('secret'), link: 'b2', hidden: true })), ['secret'])).toEqual({ pages: [], questions: ['secret', 'b2'] })
  })
  it('is also what was worked out from it, and what depends on that', () => {
    const sum = (id: string, ...of: string[]) => ({ id, type: 'calculation', label: id, settings: { parts: of.map((question) => ({ question })) } })
    expect(revealing({ pages: [
      { id: 'a', questions: [{ id: 'secret', type: 'number', label: 'secret' }, sum('one', 'secret'), sum('two', 'one')] },
      { id: 'b', showWhen: { match: 'all', conditions: [{ question: 'two', operator: 'atLeast', value: 1 }] }, questions: [{ id: 'b1', type: 'shortText', label: 'b1' }] },
    ] }, ['secret'])).toEqual({ pages: ['b'], questions: ['secret', 'one', 'two', 'b1'] })
  })
})

describe('stops on withheld pages', () => {
  const page = (id: string, showWhen?: object) => ({ id, ...(showWhen && { showWhen }), questions: [{ id: `q${id}`, type: 'shortText', label: id }] }) as FormDefinition['pages'][number]
  const rule = { match: 'all', conditions: [] }
  const list = ['welcome', 'a', 'b', 'c', 'd'].map((id, index) => ({ id, reached: 50 - index * 10, stopped: index + 1 }))
  const from = (...pages: FormDefinition['pages']) => withoutWithheld(list, ['c'], [{ pages }]).map(({ id, stopped, merged }) => [id, stopped, merged])
  it('count for the last page before that everybody sees', () => {
    expect(from(page('a'), page('b'), page('c', rule), page('d'))).toEqual([['welcome', 1, undefined], ['a', 2, undefined], ['b', 7, true], ['d', 5, undefined]])
    // Fewer people than that can have seen a page that is only sometimes shown.
    expect(from(page('a'), page('b', rule), page('c', rule), page('d'))).toEqual([['welcome', 1, undefined], ['a', 6, true], ['b', 3, undefined], ['d', 5, undefined]])
    // Nobody can be asked to stand in when there is no page that everybody sees.
    expect(withoutWithheld(list.slice(1), ['c'], [{ pages: [page('a', rule), page('b', rule), page('c', rule), page('d')] }]).map(({ id }) => id)).toEqual(['d'])
  })
})

describe('summaries', () => {
  const numbers = (...values: number[]) => { const all = new Map<number, number>(); for (const value of values) all.set(value, (all.get(value) ?? 0) + 1); return describeNumbers(all) }
  it('put many numbers into round ranges, without losing any', () => {
    expect(numbers(1, 2, 2)).toEqual({ average: 1.66666666667, median: 2, low: 1, high: 2, bars: [{ from: 1, to: 1, count: 1 }, { from: 2, to: 2, count: 2 }] })
    const ages = numbers(...Array.from({ length: 70 }, (_, index) => index + 18))
    expect(ages.bars.map(({ from, to, count }) => [from, to, count])).toEqual([[10, 20, 2], [20, 30, 10], [30, 40, 10], [40, 50, 10], [50, 60, 10], [60, 70, 10], [70, 80, 10], [80, 90, 8]])
    for (const values of [Array.from({ length: 11 }, (_, index) => index / 10), Array.from({ length: 12 }, (_, index) => -index * 1e9), Array.from({ length: 12 }, (_, index) => 1e16 + index * 2)]) {
      const { bars } = numbers(...values)
      expect(bars.length).toBeLessThanOrEqual(11)
      expect(bars.reduce((sum, { count }) => sum + count, 0)).toBe(values.length)
    }
  })
  it('survive numbers no ruler has', () => {
    const extreme = numbers(-1.7e308, 1.7e308, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9)
    expect(Number.isFinite(extreme.average)).toBe(true)
    expect(extreme.bars).toEqual([])
    expect(numbers(...Array.from({ length: 12 }, (_, index) => index * 5e-324)).bars).toEqual([])
  })
  it('never add up numbers and stars', () => {
    const version = (id: number, type: string) => ({ id, number: id, definition: { pages: [{ id: 'p', questions: [{ id: 'q', type, label: 'Q' }] }] } }) as never
    const summary = createSummary([version(2, 'rating'), version(1, 'number')], createQuestionTypes())
    summary.add(1, { q: 1e12 }); summary.add(2, { q: 4 })
    expect(summary.result()).toMatchObject([{ id: 'q', asked: 1, answered: 1, numbers: { high: 4 } }])
  })
  it('take odd answers as they come', () => {
    const summary = createSummary([{ id: 1, definition }], createQuestionTypes())
    for (const answers of [{ meal: ['soup'], stars: 'x', extras: 'a', ok: 'yes', day: 5 }, null, 'x', { meal: null }]) summary.add(1, answers)
    summary.add(2, { meal: 'soup' })
    expect(summary.result().find(({ id }) => id === 'meal')).toEqual({ id: 'meal', asked: 4, answered: 1, picks: [['soup', 1]] })
  })
})
