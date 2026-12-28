import { createRequire } from 'node:module'
import * as payloads from 'payload'
import type { CollectionConfig, PayloadRequest } from 'payload'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRecord, getLiveForm, runFormTasks, webhook, type ActionArgs, type ChoiceSource, type FollowUp, type FormDefinition, type FormsPluginOptions, type VerifyArgs } from '../../src/index.js'
import { canHaveTransactions, createSite, key, type Site } from './fixture.js'

/* What a response keeps of a choice that comes from a collection, and what happens when that changes while someone fills in the form. */

const courses: CollectionConfig = {
  slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true },
  fields: [{ name: 'title', type: 'text' }, { name: 'german', type: 'text' }, { name: 'open', type: 'checkbox', defaultValue: true }, { name: 'evenings', type: 'json' }],
}
const bookings: CollectionConfig = {
  slug: 'bookings', fields: [
    { name: 'course', type: 'relationship', relationTo: 'courses' as never }, { name: 'courses', type: 'relationship', relationTo: 'courses' as never, hasMany: true },
    { name: 'thing', type: 'relationship', relationTo: ['users', 'courses'] as never }, { name: 'title', type: 'text' },
  ],
}
const source: ChoiceSource = {
  name: 'courses', collection: 'courses', where: () => ({ open: { equals: true } }), sort: 'title', places: () => null,
  choices: (course) => {
    const label = (more = '') => (course.german ? { en: course.title + more, de: course.german + more } : course.title + more)
    return course.evenings ? course.evenings.map((evening: any) => ({ id: evening.id, label: label(`, ${evening.name}`) })) : { label: label() }
  },
}
const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'email', type: 'email', label: 'Email', required: true },
  { id: 'course', type: 'checkboxes', label: 'Course', settings: { choicesFrom: 'courses' } },
  { id: 'more', type: 'checkbox', label: 'Another one?' },
  { id: 'second', type: 'radio', label: 'Second course', settings: { choicesFrom: 'courses' }, showWhen: { match: 'all', conditions: [{ question: 'more', operator: 'isChecked' }] } },
] }] }
const full = { overrideAccess: true, showHiddenFields: true } as const
const verify = vi.fn(async (_: VerifyArgs) => true)
const crm = vi.fn(async (_: ActionArgs) => undefined)
const field = (name: string) => createRecord({ name: `to-${name}`, label: name, collection: 'bookings' as never, fields: [{ name, label: name }] })
const build = (options: FormsPluginOptions = {}, more: Parameters<typeof createSite>[1] = {}) => createSite({
  submissions: { rateLimit: false, verify }, choiceSources: [source],
  followUps: { actions: [{ name: 'crm', label: 'CRM', run: crm }, webhook({ name: 'hook', label: 'Hook', url: 'https://example.com/hook' }), ...['course', 'courses', 'thing', 'title'].map(field)] }, ...options,
}, { collections: [courses, bookings], ...more })
let site: Site
beforeAll(async () => { site = await build() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); verify.mockReset().mockResolvedValue(true); crm.mockReset() })

const course = async (data: object, on = site) => await on.payload.create({ collection: 'courses', data, ...full } as never) as any
const change = (id: unknown, data: object, on = site) => on.payload.update({ collection: 'courses', id, data, ...full } as never)
const form = async (followUps: FollowUp[] = [], on = site) => (await on.createForm({ definition, followUps })).id
const pickOf = async (id: unknown, made: any, on = site, evening?: string) => {
  const { settings } = (await getLiveForm(on.payload, id as never))!.definition.pages[0]!.questions[1]!
  return (settings!.choices as { id: string }[]).find((choice) => (choice.id === String(made.id) || choice.id.startsWith(`${made.id}-`) || choice.id.startsWith(`${made.id}_`)) && (!evening || choice.id.endsWith(`_${evening}`)))!.id
}
const say = (labels: Record<string, string>) => Object.fromEntries(Object.entries(labels).map(([pick, label]) => [pick, { label }]))
const send = (id: unknown, labels: Record<string, string>, more: object = {}, on = site) => on.submit(id, { answers: { email: 'ada@example.com', course: Object.keys(labels) }, shown: { course: say(labels) }, ...more })
const stored = async (id: unknown, on = site) => (await on.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, sort: 'createdAt', pagination: false, depth: 0, ...full } as never)).docs as any[]
const gone = { status: 409, body: { ok: false, error: 'formChanged', answers: { course: { code: 'choiceGone' } } } }
const changed = { status: 409, body: { ok: false, error: 'formChanged', answers: { course: { code: 'choiceChanged' } } } }

describe('a response', () => {
  it('keeps what each choice was called, in every language, and which document it stands for', async () => {
    const made = await course({ title: 'Pottery', german: 'Töpfern' })
    const several = await course({ title: 'Cooking', evenings: [{ id: 'mon', name: 'Monday' }, { id: 7, name: 'Tuesday' }] })
    const id = await form()
    const [pottery, monday, tuesday] = [await pickOf(id, made), await pickOf(id, several, site, 'mon'), await pickOf(id, several, site, '7')]
    // Which language they saw doesn't matter.
    expect((await send(id, { [pottery]: 'Töpfern', [monday]: 'Cooking, Monday', [tuesday]: 'Cooking, Tuesday' })).body).toEqual({ ok: true })
    const document = { relationTo: 'courses', value: several.id }
    expect((await stored(id))[0].chosen).toEqual({ course: {
      [pottery]: { label: { en: 'Pottery', de: 'Töpfern' }, document: { relationTo: 'courses', value: made.id } },
      [monday]: { label: 'Cooking, Monday', document, choice: 'mon' }, [tuesday]: { label: 'Cooking, Tuesday', document, choice: 7 },
    } })
    expect((await stored(id))[0]).toMatchObject({ summary: expect.stringContaining('Pottery'), search: expect.stringContaining('Cooking, Tuesday') })
    // Visitors get the names, and nothing about what is behind them.
    expect(JSON.stringify(await getLiveForm(site.payload, id))).not.toMatch(/relationTo|document/)
    await change(several.id, { open: false })
  })

  it('needs to say what the visitor saw, and only for what they were asked', async () => {
    const made = await course({ title: 'Drawing' })
    const id = await form()
    const pick = await pickOf(id, made)
    for (const shown of [undefined, null, 'x', {}, { course: {} }, { course: { [pick]: {} } }, { course: { [pick]: { label: 7 } } }, { course: [{ label: 'Drawing' }] }]) {
      expect(await send(id, { [pick]: 'Drawing' }, { shown })).toMatchObject({ status: 400, body: { ok: false, error: 'badRequest' } })
    }
    expect(verify).not.toHaveBeenCalled()
    // Nobody saw the second question, whatever the browser still sends for it.
    for (const more of [{}, { second: { nothing: { label: 'Nothing' } } }]) {
      expect((await site.submit(id, { answers: { email: 'a@example.com', course: [pick], second: 'nothing' }, shown: { course: say({ [pick]: 'Drawing' }), ...more } })).body).toEqual({ ok: true })
    }
    expect(await stored(id)).toMatchObject([{ answers: { course: [pick] } }, { answers: { course: [pick] } }])
    for (const { answers, chosen } of await stored(id)) expect([Object.keys(answers), Object.keys(chosen)]).toEqual([expect.not.arrayContaining(['second']), ['course']])
    // And those who picked nothing need to say nothing.
    expect((await site.submit(id, { answers: { email: 'a@example.com' } })).body).toEqual({ ok: true })
    expect((await stored(id))[2].chosen ?? null).toBeNull()
  })
})

describe('someone who has the form open', () => {
  it('has to look again when a choice is called something else, or is gone', async () => {
    const made = await course({ title: 'Monday, 7 pm' })
    const id = await form()
    const pick = await pickOf(id, made)
    await change(made.id, { title: 'Friday, 7 pm' })
    expect(await send(id, { [pick]: 'Monday, 7 pm' })).toMatchObject(changed)
    await change(made.id, { open: false })
    expect(await send(id, { [pick]: 'Friday, 7 pm' })).toMatchObject(gone)
    // It isn't a choice at all.
    expect(await send(id, { 'not an id!': 'x' })).toMatchObject({ status: 422, body: { answers: { course: { code: 'notAChoice' } } } })
    expect(verify).not.toHaveBeenCalled()
    expect(await stored(id)).toEqual([])
  })

  it('also when only their language changed, and not when only another one did', async () => {
    const made = await course({ title: 'Yoga', german: 'Yoga' })
    const id = await form()
    const pick = await pickOf(id, made)
    const say = (language: string) => send(id, { [pick]: 'Yoga' }, { shown: { course: { [pick]: { label: 'Yoga', language } } } })
    await change(made.id, { title: 'Advanced Yoga' })
    expect(await say('en')).toMatchObject(changed)
    expect((await say('de')).body).toEqual({ ok: true })
    expect(await send(id, { [pick]: 'Yoga' }, { shown: { course: { [pick]: { label: 'Yoga', language: 7 } } } })).toMatchObject({ status: 400 })
  })

  it('hears that it worked when another copy of the request did, whatever stops this one', async () => {
    vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
    for (const fails of ['token', 'lookup']) {
      const made = await course({ title: `Copies ${fails}` })
      const id = await form()
      const pick = await pickOf(id, made)
      const same = { key: key() }
      verify.mockImplementationOnce(async () => {
        expect((await send(id, { [pick]: `Copies ${fails}` }, same)).body).toEqual({ ok: true })
        if (fails === 'token') return false
        const real = site.payload.find
        vi.spyOn(site.payload, 'find').mockImplementation(((args: any) => { if (args.collection === 'courses') throw new Error('gone'); return real.call(site.payload, args) }) as never)
        return true
      })
      expect([fails, (await send(id, { [pick]: `Copies ${fails}` }, same)).body]).toEqual([fails, { ok: true }])
      expect(await stored(id)).toHaveLength(1)
      vi.mocked(site.payload.find).mockRestore?.()
    }
    // Without another copy, it still is what it is.
    const id = await form()
    verify.mockResolvedValueOnce(false)
    expect((await send(id, {})).body).toEqual({ ok: false, error: 'verificationFailed' })
  })

  it('also when that happens during the spam check', async () => {
    const made = await course({ title: 'Slow' })
    const id = await form()
    const pick = await pickOf(id, made)
    verify.mockImplementationOnce(async () => { await change(made.id, { title: 'Fast' }); return true })
    expect(await send(id, { [pick]: 'Slow' })).toMatchObject(changed)
    verify.mockImplementationOnce(async () => { await change(made.id, { open: false }); return true })
    expect(await send(id, { [pick]: 'Fast' })).toMatchObject(gone)
    expect(await stored(id)).toEqual([])
  })

  it('gets the first reply again when it got lost, whatever happened since', async () => {
    const made = await course({ title: 'Once' })
    const id = await form()
    const pick = await pickOf(id, made)
    const same = { key: key() }
    expect((await send(id, { [pick]: 'Once' }, same)).body).toEqual({ ok: true })
    await change(made.id, { title: 'Twice' })
    expect((await send(id, { [pick]: 'Once' }, same)).body).toEqual({ ok: true })
    await change(made.id, { open: false })
    expect((await send(id, { [pick]: 'Once' }, same)).body).toEqual({ ok: true })
    // The other copy of the request was stored while this one was being checked.
    const other = { key: key() }
    await change(made.id, { open: true })
    verify.mockImplementationOnce(async () => {
      expect((await send(id, { [pick]: 'Twice' }, other)).body).toEqual({ ok: true })
      await change(made.id, { open: false })
      return true
    })
    expect((await send(id, { [pick]: 'Twice' }, other)).body).toEqual({ ok: true })
    expect(await stored(id)).toHaveLength(2)
  })
})

describe('later', () => {
  it('everything still says what they picked, also when the course has another name or is gone', async () => {
    const own = await build()
    const [renamed, deleted] = [await course({ title: 'Old name', german: 'Alter Name' }, own), await course({ title: 'Deleted' }, own)]
    const sendEmail = vi.fn()
    own.payload.sendEmail = sendEmail as never
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 200 }))
    const id = await form([
      { id: 'visitor', type: 'email', to: { question: 'email' }, subject: 'You: {{course}}', message: '{{answers}}', for: 'waiting' },
      { id: 'a', type: 'action', action: 'crm', inputs: {} }, { id: 'b', type: 'action', action: 'hook', inputs: {} }, { id: 'c', type: 'email', to: { question: 'email' }, subject: 'You: {{course}}', message: 'Hi' },
    ] as FollowUp[], own)
    const [one, two] = [await pickOf(id, renamed, own), await pickOf(id, deleted, own)]
    vi.stubGlobal('fetch', fetched)
    // The first tries fail, so they are made after all of it changed.
    crm.mockRejectedValueOnce(new Error('later')); fetched.mockRejectedValueOnce(new Error('later')); sendEmail.mockRejectedValueOnce(new Error('later'))
    expect((await send(id, { [one]: 'Alter Name', [two]: 'Deleted' }, { locale: 'de' }, own)).body).toEqual({ ok: true })
    await change(renamed.id, { title: 'New name', german: 'Neuer Name' }, own)
    await own.payload.delete({ collection: 'courses', id: deleted.id, ...full } as never)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 })
    await runFormTasks(own.payload)

    expect(sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ subject: 'You: Alter Name, Deleted' }))
    const chosen = { [one]: { label: { en: 'Old name', de: 'Alter Name' }, document: { relationTo: 'courses', value: renamed.id } }, [two]: { label: 'Deleted', document: { relationTo: 'courses', value: deleted.id } } }
    const answered = crm.mock.lastCall![0].response.questions.find((question) => question.id === 'course')
    expect(answered).toMatchObject({ answer: [one, two], text: 'Alter Name, Deleted', chosen })
    expect(JSON.parse(fetched.mock.lastCall![1].body as string).data.response.questions[1]).toMatchObject({ text: 'Alter Name, Deleted', chosen })
    expect((await own.text(`/forms/${id}/export`, own.tokens.editor)).body).toMatch(/"(Old name|Alter Name), Deleted"/)
    const found = async (text: string) => (await own.request('GET', `/form-responses?where[search][like]=${encodeURIComponent(text)}`, undefined, { as: own.tokens.editor })).body.totalDocs
    expect([await found('Alter Name'), await found('Neuer')]).toEqual([1, 0])
    // Counted by what it is. Several names are one choice, by its newest.
    vi.useRealTimers()
    expect((await send(id, { [one]: 'New name' }, {}, own)).body).toEqual({ ok: true })
    const { questions } = (await own.request('GET', `/forms/${id}/insights`, undefined, { as: own.tokens.editor })).body.answers
    expect(questions.find((question: any) => question.id === 'course')).toMatchObject({ picks: [[one, 2], [two, 1]], labels: { [one]: { en: 'New name', de: 'Neuer Name' }, [two]: 'Deleted' } })
  })

  it('an error never says what they picked, in any language or by its id', async () => {
    const errors: string[] = []
    vi.spyOn(site.payload.logger, 'error').mockImplementation(((entry: { msg: string }) => { errors.push(entry.msg) }) as never)
    const made = await course({ title: 'Silent retreat', german: 'Stille Tage' })
    const id = await form([{ id: 'a', type: 'action', action: 'crm', inputs: {} } as FollowUp])
    const pick = await pickOf(id, made)
    crm.mockImplementationOnce(async ({ response }) => {
      const { label, document } = Object.values(response.questions[1]!.chosen!)[0]!
      throw new Error(`refused ${JSON.stringify(label)} for ${document.value}, ${pick}`)
    })
    expect((await send(id, { [pick]: 'Silent retreat' }, { locale: 'en' })).body).toEqual({ ok: true })
    const { docs: [delivery] } = await site.payload.find({ collection: 'form-deliveries', where: { form: { equals: id } }, ...full } as never) as unknown as { docs: { error: string }[] }
    const said = [delivery!.error, ...errors].join()
    expect(said).toContain('refused')
    expect(said).not.toMatch(/Silent|Stille/)
    expect(said).not.toContain(pick)
    // Numbers of one or two digits say nothing, and taking them out would spoil every message.
    if (String(made.id).length > 2) expect(said).not.toContain(String(made.id))
  })

  it('a record links to the course itself, where the field is a relationship', async () => {
    const [made, other] = [await course({ title: 'Linked', evenings: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }), await course({ title: 'Other' })]
    const made_ = ['course', 'courses', 'thing', 'title'].map((name) => ({ id: name, type: 'action', action: `to-${name}`, inputs: { [name]: 'course' } })) as unknown as FollowUp[]
    const id = await form(made_)
    const [a, b, c] = [await pickOf(id, made, site, 'a'), await pickOf(id, made, site, 'b'), await pickOf(id, other)]
    const all = async () => (await site.payload.find({ collection: 'bookings', depth: 0, pagination: false, sort: 'createdAt', ...full } as never)).docs as any[]
    expect((await send(id, { [a]: 'Linked, A', [b]: 'Linked, B' })).body).toEqual({ ok: true })
    const [course_, courses_, thing] = await all()
    // Two evenings of one course are one course.
    expect([course_.course, courses_.courses, thing.thing]).toEqual([made.id, [made.id], { relationTo: 'courses', value: made.id }])
    const before = (await all()).length
    vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
    expect((await send(id, { [a]: 'Linked, A', [c]: 'Other' })).body).toEqual({ ok: true })
    const after = (await all()).slice(before)
    expect(after.flatMap((doc) => doc.courses ?? [])).toEqual([made.id, other.id])
    // There is room for one in the others, and nobody guesses which.
    expect(after.every((doc) => !doc.course && !doc.thing)).toBe(true)
    const { docs } = await site.payload.find({ collection: 'form-deliveries', where: { and: [{ form: { equals: id } }, { status: { equals: 'waiting' } }] }, pagination: false, ...full } as never) as unknown as { docs: { error: string }[] }
    expect(docs.filter(({ error }) => error?.includes('room for one'))).toHaveLength(2)
  })

  it('a record never links to another course that got the number of a deleted one', async () => {
    const waiting: (() => Promise<unknown>)[] = []
    const own = await build({ followUps: { actions: [field('course')], background: (work) => { waiting.push(work) } } })
    vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    const made = await course({ title: 'Original' }, own)
    const id = await form([{ id: 'a', type: 'action', action: 'to-course', inputs: { course: 'course' } } as unknown as FollowUp], own)
    const pick = await pickOf(id, made, own)
    expect((await send(id, { [pick]: 'Original' }, {}, own)).body).toEqual({ ok: true })
    await own.payload.delete({ collection: 'courses', id: made.id, ...full } as never)
    await new Promise((done) => setTimeout(done, 5))
    await course({ title: 'Replacement' }, own)
    for (const work of waiting) await work()
    expect((await own.payload.count({ collection: 'bookings', overrideAccess: true } as never)).totalDocs).toBe(0)
    const { docs: [delivery] } = await own.payload.find({ collection: 'form-deliveries', ...full } as never) as unknown as { docs: { error: string }[] }
    expect(delivery!.error).toBe('What this person picked has been deleted, so the record can’t link to it.')
  })

  it.skipIf(!canHaveTransactions)('the site’s own `save` gets it too', async () => {
    const save = vi.fn(async (_: any) => undefined)
    const own = await build({ submissions: { rateLimit: false, save } }, { transactions: true })
    const made = await course({ title: 'Saved' }, own)
    const id = await form([], own)
    const pick = await pickOf(id, made, own)
    expect((await send(id, { [pick]: 'Saved' }, {}, own)).body).toMatchObject({ ok: true })
    expect(save.mock.lastCall![0].response.chosen).toEqual({ course: { [pick]: { label: 'Saved', document: { relationTo: 'courses', value: made.id } } } })
  })
})

describe('what was picked is as private as the answers', () => {
  it.each([false, true])('for everyone who may not see it (encrypted: %s)', async (encrypt) => {
    const own = await build({ access: { readRestricted: () => false }, ...(encrypt && { responses: { encrypt: true } }) })
    const made = await course({ title: 'Secret circle' }, own)
    const id = await form([], own)
    const pick = await pickOf(id, made, own)
    expect((await send(id, { [pick]: 'Secret circle' }, {}, own)).body).toEqual({ ok: true })
    const [response] = await stored(id, own)
    const get = async (path: string) => own.request('GET', path, undefined, { as: own.tokens.editor })
    expect((await get(`/form-responses/${response.id}`)).body.chosen).toHaveProperty('course')
    if (encrypt) {
      const raw = await own.payload.db.findOne({ collection: 'form-responses', where: { id: { equals: response.id } } } as never) as any
      expect(Object.keys(raw.chosen)).toEqual(['encrypted'])
      expect(JSON.stringify(raw)).not.toContain('Secret circle')
    }
    // Nobody can change it, or ask about it.
    await own.request('PATCH', `/form-responses/${response.id}`, { chosen: { course: {} } }, { as: own.tokens.editor })
    expect((await stored(id, own))[0].chosen).toEqual(response.chosen)
    for (const query of ['where[chosen.course][exists]=true', 'where[chosen][exists]=true', 'sort=chosen.course']) expect([query, (await get(`/form-responses?${query}`)).status]).toEqual([query, 400])
    // As for someone who sent it when the question was already restricted.
    await own.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: response.id } }, data: { restricted: ['course'], summary: null, search: null } } as never)
    for (const path of [`/form-responses/${response.id}`, '/form-responses', '/form-responses?select[chosen]=true', `/form-responses/${response.id}?select[chosen]=true`, `/forms/${id}/insights`]) {
      const { status, body } = await get(path)
      expect(status).toBe(200)
      expect(JSON.stringify(body)).not.toContain('Secret circle')
    }
    expect((await own.text(`/forms/${id}/export`, own.tokens.editor)).body).not.toContain('Secret circle')
    // It comes with @payloadcms/next.
    const near = createRequire(createRequire(process.env.PAYLOAD_MAJOR === '4' ? new URL('../../compat/payload-4/package.json', import.meta.url) : import.meta.url).resolve('@payloadcms/next/routes'))
    const [{ configToSchema }, { graphql }] = await Promise.all([import(near.resolve('@payloadcms/graphql')), import(near.resolve('graphql'))])
    const { schema } = configToSchema(own.config)
    const { docs: [user] } = await own.payload.find({ collection: 'users', ...full } as never) as any
    const { createPayloadRequest, createLocalReq = createPayloadRequest } = payloads as unknown as Record<string, (options: object, payload: unknown) => Promise<PayloadRequest>>
    const ask = async (source: string) => JSON.stringify(await graphql({ schema, source, contextValue: { req: await createLocalReq!({ user: { ...user, collection: 'users' }, payload: own.payload }, own.payload), headers: {} } }))
    const seen = await ask('{ FormResponses { totalDocs docs { chosen withheld } } }')
    expect(seen).toContain('"totalDocs":1')
    expect(seen).toContain('course')
    expect(seen).not.toContain('Secret circle')
    expect(await ask('{ FormResponses(where: { chosen: { like: "Secret" } }) { totalDocs } }')).not.toContain('"totalDocs":1')
  })

  it('stays out when the question is restricted while they send it, and out of errors about it', async () => {
    const own = await build({ access: { readRestricted: () => false } })
    vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    const made = await course({ title: 'Quiet circle', german: 'Stiller Kreis' }, own)
    const id = await form([{ id: 'a', type: 'action', action: 'crm', inputs: {} } as FollowUp], own)
    const pick = await pickOf(id, made, own)
    verify.mockImplementationOnce(async () => {
      const typed = structuredClone(definition)
      Object.assign(typed.pages[0]!.questions[0]!, { restricted: true })
      await own.payload.update({ collection: 'forms', id, data: { definition: typed, _status: 'published' }, ...full } as never)
      return true
    })
    expect(await send(id, { [pick]: 'Quiet circle' }, {}, own)).toMatchObject({ status: 409, body: { error: 'formChanged' } })
    expect(await stored(id, own)).toEqual([])
    crm.mockRejectedValueOnce(new Error('later'))
    expect((await send(id, { [pick]: 'Quiet circle' }, { version: 2 }, own)).body).toEqual({ ok: true })
    const [response] = await stored(id, own)
    await own.payload.db.updateOne({ collection: 'form-responses', where: { id: { equals: response.id } }, data: { restricted: ['email', 'course'], summary: null, search: null } } as never)
    crm.mockImplementationOnce(async (args) => { throw new Error(`no ${JSON.stringify(args.response.questions.find((one) => one.id === 'course')!.chosen)}`) })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 })
    await runFormTasks(own.payload)
    const { body } = await own.request('GET', '/form-deliveries', undefined, { as: own.tokens.editor })
    expect(body.docs[0].error).toContain('no {')
    expect(JSON.stringify(body)).not.toMatch(/Quiet|Stiller/)
  })
})
