import type { CollectionConfig } from 'payload'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { choiceId, getLiveForm, runFormTasks, type ChoiceSource, type FollowUp, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'
import { newId } from '../../src/server/ids.js'
import { createSite, databaseName, key, type Site } from './fixture.js'

/* Places that belong to a document of the site, such as a course, whichever form offers it. */

const courses: CollectionConfig = {
  slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true }, versions: { drafts: true }, trash: true,
  fields: [
    { name: 'title', type: 'text' }, { name: 'open', type: 'checkbox', defaultValue: true }, { name: 'tenant', type: 'text' },
    // Visitors may not read this one.
    { name: 'places', type: 'number', access: { read: () => false } },
    { name: 'evenings', type: 'array', fields: [{ name: 'name', type: 'text' }, { name: 'places', type: 'number' }] },
  ],
}
const none = (value: number | null | undefined) => value ?? null
const source: ChoiceSource = {
  name: 'courses', collection: 'courses', where: () => ({ open: { equals: true } }), sort: 'title',
  places: (course) => none(course.places),
  choices: (course) => (course.evenings?.length ? course.evenings.map((evening: any) => ({ id: evening.id, label: `${course.title}, ${evening.name}`, places: none(evening.places) })) : { label: course.title }),
}
const signUp = (more: object = {}, questions: FormDefinition['pages'][number]['questions'] = []): FormDefinition => ({ ...more, pages: [{ id: 'p', questions: [
  { id: 'email', type: 'email', label: 'Email', required: true },
  { id: 'people', type: 'number', label: 'How many are you?', settings: { min: 1, integer: true } },
  { id: 'course', type: 'checkboxes', label: 'Course', settings: { choicesFrom: 'courses' } }, ...questions,
] }] })
const waitingList = { places: { waitingList: true } }
const typed = (max?: number): FormDefinition => ({ ...(max && { places: { max } }), pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }] }] })

const build = (options: FormsPluginOptions = {}, more: Parameters<typeof createSite>[1] = {}) => createSite({ submissions: { rateLimit: false }, choiceSources: [source], ...options }, { collections: [courses], ...more })
let site: Site
beforeAll(async () => { site = await build() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const full = { overrideAccess: true, showHiddenFields: true } as const
const course = async (data: object = {}, on = site) => await on.payload.create({ collection: 'courses', data: { title: 'Pottery', _status: 'published', ...data }, ...full } as never) as any
const change = (id: unknown, data: object, on = site) => on.payload.update({ collection: 'courses', id, data, ...full } as never)
const form = async (definition = signUp(), more: object = {}, on = site) => (await on.createForm({ definition, ...more })).id
const publish = (id: unknown, definition: FormDefinition, more: object = {}, on = site) => on.payload.update({ collection: 'forms', id, data: { definition, _status: 'published', ...more }, ...full } as never)
const offered = async (id: unknown, on = site) => { const live = await getLiveForm(on.payload, id as never); const { settings } = live!.definition.pages[0]!.questions.find((one) => one.id === 'course')!; return { choices: settings!.choices as { id: string; label: unknown }[], places: live!.places } }
/** The ids of what a form offers, in its order. */
const ids = async (id: unknown, on = site) => (await offered(id, on)).choices.map((choice) => choice.id)
let count = 0
/** What the browser says it showed for these picks. */
const shownFor = async (id: unknown, picks: string[], on = site) => {
  const questions = (await getLiveForm(on.payload, id as never))?.definition.pages.flatMap((page) => page.questions) ?? []
  const choices = (questions.find((one) => one.id === 'course')?.settings?.choices ?? []) as { id: string; label: any }[]
  return { shown: { course: Object.fromEntries(picks.map((pick) => { const label = choices.find((choice) => choice.id === pick)?.label; return [pick, { label: typeof label === 'string' ? label : Object.values(label ?? { en: 'Gone' })[0] }] })) } }
}
const send = async (id: unknown, picks: string[] = [], more: object = {}, on = site) => (await on.submit(id, { ...(picks.length && await shownFor(id, picks, on)), version: (await getLiveForm(on.payload, id as never))?.version ?? 1, answers: { email: `someone${++count}@example.com`, ...(picks.length && { course: picks }), ...more } })).body
const responses = async (id: unknown, on = site) => (await on.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, pagination: false, sort: 'createdAt', ...full } as never)).docs as any[]
const confirmed = async (forms: unknown[], on = site) => (await Promise.all(forms.map((id) => responses(id, on)))).flat().filter(({ booking, state }) => booking === 'confirmed' && !state).length
const rows = async (on = site) => (await on.payload.find({ collection: 'form-places', pagination: false, ...full } as never)).docs as any[]
const ledger = async (on = site) => (await rows(on)).find(({ id }) => id === 'shared/main/').ledger
const decide = async (response: any, booking: string, more: object = {}, on = site) => (await on.request('POST', `/form-responses/${response.id}/place`, { booking, ...more }, { as: on.tokens.editor })).body
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })
/**
 * Publishes a form while someone's response is being stored, at the first moment the database lets it. On Postgres, a
 * new response locks its form until the transaction ends. Payload 3 can publish the form all the same, but Payload 4
 * waits for the lock, so a write that waits for the publishing would never end. There, it happens right after the
 * transaction. Resolves to whether it does.
 */
async function whenUnlocked({ req }: any, act: () => Promise<unknown>, { db } = site.payload): Promise<boolean> {
  const transaction = await req?.transactionID
  if (!transaction || process.env.PAYLOAD_MAJOR !== '4') { await act(); return false }
  const commit = db.commitTransaction
  const spy = vi.spyOn(db, 'commitTransaction').mockImplementation((async (id: any) => {
    await commit.call(db, id)
    if (await id === transaction) { spy.mockRestore(); await act() }
  }) as never)
  return true
}
/** Does something right before the first write that matches, or after its transaction: see `whenUnlocked`. */
function before(matches: (args: any) => boolean, act: () => Promise<unknown>, on = site) {
  const real = on.payload.db.updateOne
  let [done, after] = [false, false]
  vi.spyOn(on.payload.db, 'updateOne').mockImplementation((async (args: any) => {
    if (!done && matches(args)) { done = true; after = await whenUnlocked(args, act, on.payload) }
    return real.call(on.payload.db, args)
  }) as never)
  return { wasAfter: () => after }
}

describe('a course in several forms', () => {
  it('never gives its last place twice, whichever form and evening people choose', async () => {
    for (let round = 0; round < 5; round++) {
      await course({ title: `Round ${round}`, places: 1, evenings: [{ name: 'Monday', places: 5 }, { name: 'Tuesday', places: 5 }] })
      const forms = [await form(), await form()]
      const [monday, tuesday] = (await offered(forms[0])).choices.filter(({ label }) => String(label).startsWith(`Round ${round}`)).map(({ id }) => id) as [string, string]
      const replies = await Promise.all([0, 1, 2, 3, 4, 5].map((at) => send(forms[at % 2], [at % 3 ? monday : tuesday])))
      expect(replies.filter(({ booking }) => booking === 'confirmed'), JSON.stringify(replies)).toHaveLength(1)
      expect(replies.filter(({ ok }) => !ok).map(({ answers }) => answers)).toEqual(Array.from({ length: 5 }, () => ({ course: { code: 'choiceFull' } })))
      expect(await confirmed(forms)).toBe(1)
    }
  })

  it('gives both evenings or neither, and one place in the course for the two', async () => {
    const { evenings } = await course({ places: 3, title: 'Both', evenings: [{ name: 'Monday', places: 3 }, { name: 'Tuesday', places: 1 }] })
    const [one, two] = [await form(), await form()]
    const [monday, tuesday] = evenings.map((evening: any) => evening.id)
    const all = await ids(one)
    const [first, second] = [all.find((id) => id.endsWith(monday))!, all.find((id) => id.endsWith(tuesday))!]
    expect(await send(one, [first, second])).toMatchObject({ booking: 'confirmed' })
    expect(await send(two, [first, second])).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    // Nothing of that was taken, so two more fit into the course, and not three.
    const groups = await form(signUp({ places: { max: 50, countBy: 'people' } }))
    expect(await send(groups, [first], { people: 3 })).toMatchObject({ ok: false })
    expect(await send(groups, [first], { people: 2 })).toMatchObject({ booking: 'confirmed' })
    expect(await send(two, [first])).toMatchObject({ ok: false })
  })

  it('counts the limits of each form too', async () => {
    const { id } = await course({ title: 'Own limits', places: 10 })
    const small = await form(signUp({ places: { max: 1 } }))
    const other = await form(signUp({ places: { max: 2 } }))
    const pick = (await ids(small)).find((one) => one.startsWith(String(id)))!
    expect(await send(small, [pick])).toMatchObject({ booking: 'confirmed' })
    expect(await send(small)).toMatchObject({ error: 'full' })
    expect(await send(other)).toMatchObject({ booking: 'confirmed' })
    // The course has room, and so does this form.
    const { full } = (await offered(other)).places!
    expect(full).not.toContain('form')
    expect(full).not.toContain(`course:${pick}`)
  })

  it('follows the course at once when it gets more or fewer places, and keeps everyone who has one', async () => {
    const { id } = await course({ title: 'Changing', places: null })
    const forms = [await form(), await form()]
    const pick = (await ids(forms[0])).find((one) => one.startsWith(String(id)))!
    // Without a limit, they count all the same.
    await send(forms[0], [pick]); await send(forms[1], [pick])
    await change(id, { places: 2 })
    expect((await offered(forms[1])).places!.full).toContain(`course:${pick}`)
    expect(await send(forms[1], [pick])).toMatchObject({ ok: false })
    await change(id, { places: 1 })
    expect(await send(forms[1], [pick])).toMatchObject({ ok: false })
    await change(id, { places: 3 })
    expect(await send(forms[1], [pick])).toMatchObject({ booking: 'confirmed' })
    expect(Object.values((await ledger()).taken).filter((entry: any) => entry.pools.some((pool: string) => pool.includes(`/${pick}`)))).toHaveLength(3)
  })

  it('has one waiting list, and nobody passes it through another form', async () => {
    const { id } = await course({ title: 'Queue', places: 1 })
    const [lists, plain] = [await form(signUp(waitingList)), await form()]
    const pick = (await ids(lists)).find((one) => one.startsWith(String(id)))!
    await send(lists, [pick])
    expect(await send(lists, [pick])).toMatchObject({ booking: 'waiting' })
    const [first, waits] = await responses(lists)
    expect(await decide(first, 'canceled')).toMatchObject({ ok: true })
    expect((await offered(plain)).places!.full).toContain(`course:${pick}`)
    expect(await send(plain, [pick])).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    expect(await decide(waits, 'confirmed')).toMatchObject({ booking: 'confirmed' })
    expect(await decide(first, 'confirmed')).toMatchObject({ ok: false, error: 'full' })
  })

  it('isn’t held up by a group that no longer fits its own form, and says the same when opened and when sent', async () => {
    const { id } = await course({ title: 'Group', places: 2 })
    const group = (max: number) => signUp({ places: { max, countBy: 'people', waitingList: true } })
    const [f, g] = [await form(group(5)), await form()]
    const pick = (await ids(g)).find((one) => one.startsWith(String(id)))!
    await send(g, [pick])
    expect(await send(f, [pick], { people: 2 })).toMatchObject({ booking: 'waiting' })
    const [first] = await responses(g)
    await decide(first, 'canceled')
    // They could have both places now, so nobody else gets one.
    expect((await offered(g)).places!.full).toContain(`course:${pick}`)
    expect(await send(g, [pick])).toMatchObject({ ok: false })
    await publish(f, group(1))
    expect((await offered(g)).places!.full).not.toContain(`course:${pick}`)
    expect(await send(g, [pick])).toMatchObject({ booking: 'confirmed' })
  })

  it('isn’t held up by a group that also waits for a course which is too small for them now', async () => {
    const [a, b] = [await course({ title: 'Wide', places: 2 }), await course({ title: 'Narrow', places: 2 })]
    const [f, g] = [await form(signUp({ places: { max: 50, countBy: 'people', waitingList: true } })), await form()]
    const all = await ids(g)
    const [wide, narrow] = [a, b].map((made) => all.find((one) => one.startsWith(String(made.id)))!) as [string, string]
    await send(g, [wide])
    expect(await send(f, [wide, narrow], { people: 2 })).toMatchObject({ booking: 'waiting' })
    await decide((await responses(g))[0], 'canceled')
    expect(await send(g, [wide])).toMatchObject({ ok: false })
    // Nobody has booked since, so the register doesn't know.
    await change(b.id, { places: 1 })
    expect((await offered(g)).places!.full).not.toContain(`course:${wide}`)
    expect(await send(g, [wide])).toMatchObject({ booking: 'confirmed' })
  })

  it('looks its limits up once, however many wait with however many combinations', async () => {
    const own = await build()
    for (const title of ['A', 'B', 'C', 'D']) await course({ title, places: 1 }, own)
    const [f, g] = [await form(signUp(waitingList), {}, own), await form(signUp(), {}, own)]
    const all = await ids(f, own)
    await send(g, all, {}, own)
    for (let mask = 1; mask < 16; mask++) await send(f, all.filter((_, at) => mask & (1 << at)), {}, own)
    await decide((await responses(g, own))[0], 'canceled', {}, own)
    const reads = vi.spyOn(own.payload.db, 'find')
    expect((await offered(g, own)).places!.full).toHaveLength(4)
    // What is on offer, in two steps, and the limits of what others wait for. Those twice, because the form was only just published.
    expect(reads.mock.calls.filter(([args]) => args.collection === 'courses').length).toBeLessThanOrEqual(4)
  })

  it('isn’t held up by those who wait in a form that has no waiting list anymore', async () => {
    const { id } = await course({ title: 'Given up', places: 1 })
    const [f, g] = [await form(signUp(waitingList)), await form()]
    const pick = (await ids(g)).find((one) => one.startsWith(String(id)))!
    await send(g, [pick]); await send(f, [pick])
    await decide((await responses(g))[0], 'canceled')
    expect(await send(g, [pick])).toMatchObject({ ok: false })
    await publish(f, signUp())
    expect((await offered(g)).places!.full).not.toContain(`course:${pick}`)
    expect(await send(g, [pick])).toMatchObject({ booking: 'confirmed' })
  })

  it('gives the place back when a response is deleted, in any form', async () => {
    const { id } = await course({ title: 'Deleted', places: 1 })
    const [one, two] = [await form(), await form()]
    const pick = (await ids(one)).find((found) => found.startsWith(String(id)))!
    await send(one, [pick])
    expect(await send(two, [pick])).toMatchObject({ ok: false })
    await site.payload.delete({ collection: 'form-responses', id: (await responses(one))[0].id, overrideAccess: true } as never)
    expect(await send(two, [pick])).toMatchObject({ booking: 'confirmed' })
  })

  it('isn’t offered while one of its sources can’t say how many places it has, and shows what the strictest says', async () => {
    const alias = (name: string, places: ChoiceSource['places']): ChoiceSource => ({ ...source, name, places })
    const by = (name: string) => JSON.parse(JSON.stringify(signUp({ places: { showLeft: true, max: 50 } })).replace('"choicesFrom":"courses"', `"choicesFrom":"${name}"`))
    const broken = await build({ choiceSources: [alias('one', () => null), alias('two', (doc) => doc.missing), alias('three', (doc) => none(doc.places))] })
    vi.spyOn(broken.payload.logger, 'error').mockImplementation(() => {})
    await course({ places: 1 }, broken)
    for (const name of ['one', 'two', 'three']) expect(await ids(await form(by(name), {}, broken), broken)).toEqual([])
    const strict = await build({ choiceSources: [alias('one', () => 2), alias('two', () => 1)] })
    await course({}, strict)
    const id = await form(by('one'), {}, strict)
    const [pick] = await ids(id, strict)
    expect((await offered(id, strict)).places!.left).toMatchObject({ [`course:${pick}`]: 1 })
    await send(id, [pick!], {}, strict)
    expect((await offered(id, strict)).places!.full).toEqual([`course:${pick}`])
  })

  it('has the same places through two sources, and the stricter limit counts', async () => {
    const own = await build({ choiceSources: [source, { ...source, name: 'evening', places: () => 1 }] })
    const { id } = await course({ places: 2 }, own)
    const [one, two] = [await form(signUp(), {}, own), await form(JSON.parse(JSON.stringify(signUp()).replace('"choicesFrom":"courses"', '"choicesFrom":"evening"')), {}, own)]
    const pick = (await ids(one, own))[0]!
    expect(pick.startsWith(String(id))).toBe(true)
    expect(await send(one, [pick], {}, own)).toMatchObject({ booking: 'confirmed' })
    expect(await send(two, [pick], {}, own)).toMatchObject({ ok: false })
    expect(await send(one, [pick], {}, own)).toMatchObject({ ok: false })
  })
})

describe('what someone takes', () => {
  it('stays as many as they came with, also when the form stops asking', async () => {
    const { id } = await course({ title: 'Two of us', places: 2 })
    const group = signUp({ places: { max: 50, countBy: 'people' } })
    const [a, b] = [await form(group), await form()]
    const pick = (await ids(a)).find((one) => one.startsWith(String(id)))!
    expect(await send(a, [pick], { people: 2 })).toMatchObject({ booking: 'confirmed' })
    const [two] = await responses(a)
    await decide(two, 'canceled')
    await publish(a, signUp())
    expect(await decide(two, 'confirmed')).toMatchObject({ booking: 'confirmed' })
    expect(await send(b, [pick])).toMatchObject({ ok: false })
  })
  it('is what the form they opened asked for', async () => {
    const { id } = await course({ title: 'Opened before', places: 2 })
    const [a, b] = [await form(signUp({ places: { max: 50, countBy: 'people' } })), await form()]
    const pick = (await ids(a)).find((one) => one.startsWith(String(id)))!
    await publish(a, signUp())
    expect((await site.submit(a, { ...await shownFor(a, [pick]), version: 1, answers: { email: 'a@example.com', people: 2, course: [pick] } })).body).toMatchObject({ booking: 'confirmed' })
    expect(await send(b, [pick])).toMatchObject({ ok: false })
  })
})

describe('a group', () => {
  const plain = (places?: object): FormDefinition => ({ ...(places && { places }), pages: [{ id: 'p', questions: signUp().pages[0]!.questions.slice(0, 2) }] })
  const counted = signUp({ places: { max: 3, countBy: 'people' } })

  it.each(['before', 'during'])('stays as many when its place is canceled and given again, with a first limit %s sending', async (when) => {
    const id = await form(plain())
    const { db } = site.payload
    const real = db.create
    let done = when === 'before'
    vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
      if (!done && args.collection === 'form-responses') { done = true; await publish(id, counted) }
      return real.call(db, args)
    }) as never)
    expect((await site.submit(id, { version: 1, answers: { email: 'group@example.com', people: 3 } })).body).toMatchObject({ ok: true })
    vi.restoreAllMocks()
    if (when === 'before') await publish(id, counted)
    expect(await send(id)).toMatchObject({ error: 'full' })
    const [group] = await responses(id)
    expect(await decide(group, 'canceled')).toMatchObject({ booking: 'canceled' })
    await publish(id, signUp({ places: { max: 3 } }))
    expect(await decide(group, 'confirmed')).toMatchObject({ booking: 'confirmed' })
    expect(await send(id)).toMatchObject({ error: 'full' })
  })

  it('stays as many when it came by an older form while there was no limit', async () => {
    const id = await form(plain({ max: 3, countBy: 'people' }))
    await publish(id, plain())
    expect((await site.submit(id, { version: 1, answers: { email: 'group@example.com', people: 3 } })).body).toEqual({ ok: true })
    await publish(id, plain({ max: 3 }))
    expect(await send(id)).toMatchObject({ error: 'full' })
  })

  it('is as many as the form asks for when it gets its places, not when it was sent', async () => {
    const { id: made } = await course({ title: 'Counting', places: 3 })
    const id = await form(signUp({ places: { max: 3 } }))
    const pick = (await ids(id)).find((one) => one.startsWith(String(made)))!
    const shown = await shownFor(id, [pick])
    const { db } = site.payload
    const real = db.create
    let done = false
    vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
      if (!done && args.collection === 'form-responses') { done = true; await publish(id, counted) }
      return real.call(db, args)
    }) as never)
    expect((await site.submit(id, { ...shown, version: 1, answers: { email: 'group@example.com', people: 3, course: [pick] } })).body).toMatchObject({ booking: 'confirmed' })
    vi.restoreAllMocks()
    expect(await send(id, [pick])).toMatchObject({ error: 'full' })
  })
})

describe('someone who still has an older form open', () => {
  const group = signUp({ places: { max: 5, countBy: 'people' } })
  it('takes as many places as the form asks for now', async () => {
    const id = await form(signUp({ places: { max: 5 } }))
    await getLiveForm(site.payload, id)
    await publish(id, group)
    expect((await site.submit(id, { version: 1, answers: { email: 'a@example.com', people: 4 } })).body).toMatchObject({ booking: 'confirmed' })
    expect(await send(id, [], { people: 2 })).toMatchObject({ ok: false })
    expect(await send(id, [], { people: 1 })).toMatchObject({ booking: 'confirmed' })
  })
  it('doesn’t tell everyone how many they are, once only some people may see that', async () => {
    const own = await build({ access: { readRestricted: () => true } })
    const id = await form(group, {}, own)
    const next = signUp({ places: { max: 5, showLeft: true } })
    next.pages[0]!.questions[1]!.restricted = true
    await publish(id, next, {}, own)
    expect((await own.submit(id, { version: 1, answers: { email: 'a@example.com', people: 3 } })).body).toEqual({ ok: false, error: 'formChanged' })
    expect((await own.submit(id, { version: 1, answers: { email: 'a@example.com' } })).body).toMatchObject({ booking: 'confirmed' })
    expect((await getLiveForm(own.payload, id))!.places!.left).toMatchObject({ form: 4 })
  })
})

describe('going over a limit', () => {
  it('isn’t allowed because of another course that has the number of the one that is gone', async () => {
    if (databaseName !== 'sqlite') return
    const own = await createSite({ submissions: { rateLimit: false }, choiceSources: [source] }, { collections: [{ ...courses, access: { ...courses.access, update: ({ id }: any) => (id === undefined ? false : { title: { equals: 'Mine' } }) } }] })
    const made = await course({ title: 'Not mine', places: 1 }, own)
    const id = await form(signUp(waitingList), {}, own)
    const [pick] = await ids(id, own)
    await send(id, [pick!], {}, own); await send(id, [pick!], {}, own)
    await own.payload.delete({ collection: 'courses', id: made.id, overrideAccess: true } as never)
    expect((await course({ title: 'Mine', places: 1 }, own)).id).toBe(made.id)
    expect(await decide((await responses(id, own))[1], 'confirmed', { over: true }, own)).toMatchObject({ error: 'overNotAllowed' })
  })
  it('needs someone who may change the course, because it is for every form', async () => {
    let may: any = true
    const own = await createSite({ submissions: { rateLimit: false }, choiceSources: [source] }, { collections: [{ ...courses, access: { ...courses.access, update: () => may } }] })
    const made = await course({ places: 1 }, own)
    const id = await form(signUp({ places: { waitingList: true } }), {}, own)
    const [pick] = await ids(id, own)
    for (let index = 0; index < 4; index++) await send(id, [pick!], {}, own)
    const [, second, third, fourth] = await responses(id, own)
    for (const no of [false, { title: { equals: 'Another' } }]) {
      may = no
      expect(await decide(second, 'confirmed', { over: true }, own)).toMatchObject({ ok: false, error: 'overNotAllowed' })
    }
    expect(await confirmed([id], own)).toBe(1)
    may = { title: { equals: 'Pottery' } }
    expect(await decide(second, 'confirmed', { over: true }, own)).toMatchObject({ booking: 'confirmed' })
    // Nobody can say anymore whether it meets a condition.
    may = true
    await own.payload.delete({ collection: 'courses', id: made.id, overrideAccess: true } as never)
    may = { title: { equals: 'Pottery' } }
    expect(await decide(third, 'confirmed', { over: true }, own)).toMatchObject({ error: 'overNotAllowed' })
    may = true
    expect(await decide(fourth, 'confirmed', { over: true }, own)).toMatchObject({ booking: 'confirmed' })
  })
  it('of the form itself doesn’t', async () => {
    const own = await createSite({ submissions: { rateLimit: false }, choiceSources: [source] }, { collections: [{ ...courses, access: { ...courses.access, update: () => false } }] })
    await course({ places: 5 }, own)
    const id = await form(signUp({ places: { max: 1, waitingList: true } }), {}, own)
    const [pick] = await ids(id, own)
    await send(id, [pick!], {}, own); await send(id, [pick!], {}, own)
    expect(await decide((await responses(id, own))[1], 'confirmed', { over: true }, own)).toMatchObject({ booking: 'confirmed' })
  })
})

describe('a form that starts to share', () => {
  it('counts someone whose response was on its way when it got its first limit', async () => {
    for (const next of [signUp({ places: { max: 1 } }), { ...typed(), places: { max: 1 } }]) {
      const id = await form(typed())
      const { db } = site.payload
      const real = db.create
      let other: any
      vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
        if (!other && args.collection === 'form-responses') { other = {}; await publish(id, next); other = await send(id) }
        return real.call(db, args)
      }) as never)
      // In a transaction, publishing would wait for a connection that SQLite and Postgres have here.
      const late = (await site.submit(id, { version: 1, answers: { email: 'late@example.com' } })).body
      vi.restoreAllMocks()
      expect([other, late]).toMatchObject([{ booking: 'confirmed' }, { ok: false, error: 'full' }])
      expect(await responses(id)).toHaveLength(1)
    }
  })

  it('gives that response a place only if there is one, also when someone opened the form and counted it before', async () => {
    for (const next of [signUp({ places: { max: 1 } }), typed(1)]) {
      const id = await form(typed())
      const { db } = site.payload
      const real = db.create
      let other: any
      vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
        if (other || args.collection !== 'form-responses') return real.call(db, args)
        other = {}
        await publish(id, next)
        other = await send(id)
        const stored = await real.call(db, args)
        await getLiveForm(site.payload, id)
        return stored
      }) as never)
      const late = (await site.submit(id, { version: 1, answers: { email: 'late@example.com' } })).body
      vi.restoreAllMocks()
      expect([other, late]).toMatchObject([{ booking: 'confirmed' }, { ok: false, error: 'full' }])
      expect((await getLiveForm(site.payload, id))!.places!.full).toContain('form')
      expect(await responses(id)).toHaveLength(1)
    }
  })

  it.each(['a second copy', 'the next try after a crash'])('decides only once, also for %s that comes before the first look is over', async (who) => {
    vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
    for (const next of [signUp({ places: { max: 1 } }), typed(1)]) {
      const id = await form(typed())
      const body = { version: 1, key: key(), answers: { email: 'late@example.com' } }
      const { db } = site.payload
      const [create, update] = [db.create, db.updateOne]
      let [other, again]: any[] = []
      let [stopped, reopened] = [false, false]
      vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
        if (other || args.collection !== 'form-responses') return create.call(db, args)
        other = {}
        await publish(id, next)
        other = await send(id)
        const stored = await create.call(db, args)
        // Someone opens the form, which counts it.
        await getLiveForm(site.payload, id)
        return stored
      }) as never)
      vi.spyOn(db, 'updateOne').mockImplementation((async (args: any) => {
        if (stopped) throw new Error('stopped')
        const result = await update.call(db, args)
        if (reopened || args.collection !== 'form-responses' || args.data.state !== 'open') return result
        reopened = true
        if (who === 'a second copy') again = (await site.submit(id, body)).body
        else { stopped = true; throw new Error('stopped') }
        return result
      }) as never)
      const late = (await site.submit(id, body)).body
      vi.restoreAllMocks()
      vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
      again ??= (await site.submit(id, body)).body
      expect(reopened).toBe(true)
      expect(other).toMatchObject({ booking: 'confirmed' })
      expect([late.ok, again], JSON.stringify([late, again])).toEqual([false, expect.objectContaining({ ok: false, error: 'full' })])
      expect(await confirmed([id])).toBe(1)
      expect(await responses(id)).toHaveLength(1)
    }
  })

  it('gives one place once when a copy slept while the first request was free, counted, and had to ask again', async () => {
    // In a transaction nobody sees the response yet, so some of this can't happen there. Then nobody waits for it.
    const gate = () => { let open!: () => void; const passed = new Promise<void>((done) => { open = done; setTimeout(done, 1500) }); return { open, passed } }
    vi.spyOn(site.payload, 'sendEmail').mockResolvedValue(undefined)
    for (const next of [signUp({ places: { max: 1 } }), typed(1)]) {
      const id = await form(typed(), { followUps: [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hello', for: 'everyone' }] })
      const body = { version: 1, key: key(), answers: { email: 'late@example.com' } }
      const { db } = site.payload
      const [create, update, findOne] = [db.create, db.updateOne, db.findOne]
      const [asleep, wake, decided, reopened] = [gate(), gate(), gate(), gate()]
      let [holdNext, limited, awake, after]: boolean[] = [false, false, false, false]
      let [copy, other]: any[] = []
      vi.spyOn(db, 'create').mockImplementation((async (args: any) => {
        const stored = await create.call(db, args)
        // The copy finds the response `open`, and sleeps before it looks at the register.
        if (args.collection === 'form-responses' && !copy) { holdNext = true; copy = site.submit(id, body); await asleep.passed }
        return stored
      }) as never)
      vi.spyOn(db, 'findOne').mockImplementation((async (args: any) => {
        if (holdNext && args.collection === 'form-places') { holdNext = false; asleep.open(); await wake.passed }
        return findOne.call(db, args)
      }) as never)
      vi.spyOn(db, 'updateOne').mockImplementation((async (args: any) => {
        const state = args.collection === 'form-responses' ? args.data.state : undefined
        if (state === 'free' && !limited) {
          limited = true
          const goOn = async () => {
            // Someone opens the form, which counts it. Then the copy goes on.
            await getLiveForm(site.payload, id)
            awake = true
            wake.open()
          }
          let written = false
          after = await whenUnlocked(args, async () => { await publish(id, next); other = await send(id); if (written) await goOn() })
          const result = await update.call(db, args)
          written = true
          if (!after) await goOn()
          return result
        }
        // The copy has decided something, and the first request reopens the response before that is written.
        if (awake && (state === 'accepted' || state === 'free')) { decided.open(); await reopened.passed }
        if (awake && state === 'open') { await decided.passed; const result = await update.call(db, args); reopened.open(); return result }
        return update.call(db, args)
      }) as never)
      const late = (await site.submit(id, body)).body
      const again = (await copy).body
      vi.mocked(db.create).mockRestore(); vi.mocked(db.findOne).mockRestore(); vi.mocked(db.updateOne).mockRestore()
      if (after) {
        // Everybody could see it before the form had a limit, so it is counted. The copy goes on as soon as the
        // transaction ends. If that is before the limit, nobody is told of a place, but both hear the same.
        expect(other).toMatchObject({ ok: false, error: 'full' })
        expect(late).toMatchObject({ ok: true })
        expect(again).toEqual(late)
        expect((await responses(id)).map(({ state }) => state ?? null)).toEqual([null])
        // In the shared register, or the form's own.
        expect((await rows()).flatMap(({ ledger }) => Object.values(ledger.taken ?? {})).filter((entry: any) => entry.form === String(id))).toHaveLength(1)
        continue
      }
      expect(other).toMatchObject({ booking: 'confirmed' })
      expect([late, again]).toMatchObject([{ ok: false }, { ok: false }])
      expect([late.error, again.error].filter((error) => !['full', 'unavailable'].includes(error)), JSON.stringify([late, again])).toEqual([])
      expect(await confirmed([id])).toBe(1)
      expect(await responses(id)).toHaveLength(1)
    }
  }, 30_000)

  it('puts someone on the waiting list whom a server left before the second look', async () => {
    const id = await form(typed())
    const version = ((await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, ...full } as never)).docs[0] as any).id
    await publish(id, signUp({ places: { max: 1, waitingList: true } }))
    expect(await send(id)).toMatchObject({ booking: 'confirmed' })
    const [now, left] = [new Date().toISOString(), newId()]
    await site.payload.db.create({ collection: 'form-responses', data: { id: left, form: id, version, status: 'new', key: key(), answers: { email: 'a@example.com' }, state: 'free', todo: { files: [], followUps: [] }, createdAt: now, updatedAt: now } } as never)
    later(11)
    // Several servers look after it at once.
    await Promise.all([runFormTasks(site.payload), runFormTasks(site.payload), runFormTasks(site.payload)])
    expect((await responses(id)).map(({ booking, state }) => [booking, state ?? null]).sort()).toEqual([['confirmed', null], ['waiting', null]])
    expect(Object.entries((await ledger()).waiting).filter(([, entry]: any) => entry.form === String(id)).map(([key]) => key)).toEqual([left])
  })

  it.each(['free', 'accepted'])('lets one of two in when it gets its first limit right before someone is %s', async (state) => {
    const followUps: FollowUp[] = [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hello', for: 'everyone' }]
    const sendEmail = vi.spyOn(site.payload, 'sendEmail').mockResolvedValue(undefined)
    const id = await form(typed(), { followUps })
    let other: any
    const { wasAfter } = before(({ collection, data }) => collection === 'form-responses' && data.state === state, async () => {
      await publish(id, signUp({ places: { max: 1 } }))
      other = await send(id)
    })
    const late = (await site.submit(id, { version: 1, answers: { email: 'late@example.com' } })).body
    await getLiveForm(site.payload, id)
    // Whoever counted first has it, and the other one is told.
    expect([other, late].filter(({ ok }) => ok), JSON.stringify([other, late])).toHaveLength(1)
    expect([other, late].filter(({ error }) => error === 'full')).toHaveLength(1)
    // One that everybody could see before the limit came is counted.
    expect(late.ok).toBe(state === 'accepted' || wasAfter())
    expect((await responses(id)).map(({ state }) => state ?? null)).toEqual([null])
    expect(Object.values((await ledger()).taken).filter((entry: any) => entry.form === String(id))).toHaveLength(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('finishes what a server left before the second look, and removes it when there is no place', async () => {
    for (const max of [1, 2]) {
      const id = await form(typed())
      const version = ((await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, ...full } as never)).docs[0] as any).id
      await publish(id, signUp({ places: { max } }))
      expect(await send(id)).toMatchObject({ booking: 'confirmed' })
      const now = new Date().toISOString()
      await site.payload.db.create({ collection: 'form-responses', data: { id: newId(), form: id, version, status: 'new', key: key(), answers: { email: 'a@example.com' }, state: 'free', todo: { files: [], followUps: [] }, createdAt: now, updatedAt: now } } as never)
      later(11)
      await runFormTasks(site.payload)
      vi.useRealTimers()
      expect((await responses(id)).map(({ state }) => state ?? null)).toEqual(Array.from({ length: max }, () => null))
      expect(await confirmed([id])).toBe(max)
    }
  })

  it('counts everyone who signed up before, once it gets a limit', async () => {
    const id = await form(typed())
    for (let index = 0; index < 4; index++) expect(await send(id)).toEqual({ ok: true })
    await publish(id, signUp())
    await send(id)
    await publish(id, signUp({ places: { max: 6 } }))
    expect(await send(id)).toMatchObject({ booking: 'confirmed' })
    expect(await send(id)).toMatchObject({ error: 'full' })
  })

  it('counts a response that was stored before, and is accepted after', async () => {
    const id = await form(typed())
    const version = ((await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, ...full } as never)).docs[0] as any).id
    const now = new Date().toISOString()
    // A server stopped after storing it.
    await site.payload.db.create({ collection: 'form-responses', data: { id: newId(), form: id, version, status: 'new', key: key(), answers: { email: 'a@example.com' }, state: 'open', todo: { files: [], followUps: [] }, createdAt: now, updatedAt: now } } as never)
    await publish(id, signUp({ places: { max: 1 } }))
    expect((await offered(id)).places!.full).not.toContain('form')
    const response = (await responses(id))[0]
    // Someone else is faster, so there is none left when it goes on.
    expect(await send(id)).toMatchObject({ booking: 'confirmed' })
    later(11)
    await runFormTasks(site.payload)
    expect(await confirmed([id])).toBe(1)
    expect((await responses(id)).map(({ id }) => id)).not.toContain(response.id)
  })

  it('can’t, once people have a place in its own register or wait there', async () => {
    const id = await form(typed(1))
    await send(id)
    await expect(publish(id, signUp())).rejects.toMatchObject({ message: expect.stringContaining('Duplicate the form') })
    // It goes on as it was.
    expect(await send(id)).toMatchObject({ error: 'full' })
    // One that only ever had a limit can.
    const fresh = await form(typed(1))
    await getLiveForm(site.payload, fresh)
    await publish(fresh, signUp({ places: { max: 1 } }))
    expect(await send(fresh)).toMatchObject({ booking: 'confirmed' })
    expect(await send(fresh)).toMatchObject({ error: 'full' })
  })

  it('sends whoever books at that moment to the shared register', async () => {
    const id = await form(typed(1))
    await getLiveForm(site.payload, id)
    // Between reading its own register and writing to it.
    if (databaseName === 'postgres') return
    before(({ collection, data }) => collection === 'form-places' && 'ledger' in data && !data.home, () => publish(id, signUp({ places: { max: 1 } })))
    expect(await send(id)).toMatchObject({ booking: 'confirmed' })
    vi.restoreAllMocks()
    expect((await rows()).find((row) => row.id === String(id)).home).toBe('shared/main/')
    expect(await send(id)).toMatchObject({ error: 'full' })
    expect(await confirmed([id])).toBe(1)
  })

  it('stays there, also without the question', async () => {
    const { id: made } = await course({ title: 'Leaving', places: 5 })
    const id = await form(signUp({ places: { max: 2 } }))
    const pick = (await ids(id)).find((one) => one.startsWith(String(made)))!
    await send(id, [pick])
    await publish(id, typed(2))
    expect(await send(id)).toMatchObject({ booking: 'confirmed' })
    expect(await send(id)).toMatchObject({ error: 'full' })
    await publish(id, signUp({ places: { max: 3 } }))
    expect(await send(id, [pick])).toMatchObject({ booking: 'confirmed' })
    expect(await send(id, [pick])).toMatchObject({ error: 'full' })
  })
})

describe('a register that a server with 0.1 has tidied', () => {
  it('counts the people of all its forms again, and those who wait', async () => {
    await site.payload.delete({ collection: 'courses', where: { title: { equals: 'Tidied' } }, overrideAccess: true } as never)
    const made = await course({ title: 'Tidied', places: 1 })
    const [one, two] = [await form(signUp(waitingList)), await form()]
    const pick = choiceId(made)
    await send(two, [pick]); await send(one, [pick])
    later(20)
    await getLiveForm(site.payload, one as never)
    const row = (await rows()).find(({ id }) => id === 'shared/main/')
    // It looks for the responses of a form called “shared/main/”, finds none, and takes everyone out.
    await site.payload.db.updateOne({ collection: 'form-places', id: 'shared/main/', data: { revision: row.revision + 1, ledger: { ...row.ledger, version: '', counted: 0, taken: {}, waiting: {} } } } as never)
    const third = await form()
    expect((await offered(third)).places!.full).toContain(`course:${pick}`)
    expect(await send(third, [pick])).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    // Whoever waited still comes first.
    expect(await decide((await responses(two))[0], 'canceled')).toMatchObject({ ok: true })
    expect(await send(third, [pick])).toMatchObject({ ok: false })
    expect(await decide((await responses(one))[0], 'confirmed')).toMatchObject({ booking: 'confirmed' })
  })

  it('keeps the forms of those who are still in it', async () => {
    const own = await build()
    const made = await course({ title: 'Young', places: 1 }, own)
    const [one, two] = [await form(signUp(waitingList), {}, own), await form(signUp(), {}, own)]
    const pick = choiceId(made)
    await send(one, [pick], {}, own); await send(one, [pick], {}, own)
    // 0.1 only takes out who is older than ten minutes. It leaves the others as they are, and puts its version back.
    const row = (await rows(own)).find(({ id }) => id === 'shared/main/')
    await own.payload.db.updateOne({ collection: 'form-places', id: 'shared/main/', data: { revision: row.revision + 1, ledger: { ...row.ledger, version: '', counted: 0 } } } as never)
    expect(await decide((await responses(one, own))[0], 'canceled', {}, own)).toMatchObject({ ok: true })
    // Whoever waits comes first, by the rules of the form they came from.
    expect((await offered(two, own)).places!.full).toContain(`course:${pick}`)
    expect(await send(two, [pick], {}, own)).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    const { taken, waiting } = await ledger(own)
    expect([...Object.values(taken), ...Object.values(waiting)].map((entry: any) => entry.form)).toEqual([String(one)])
    expect(await decide((await responses(one, own))[1], 'confirmed', {}, own)).toMatchObject({ booking: 'confirmed' })
  })
})

describe('a course without places', () => {
  it('lets people wait, because it can get some', async () => {
    const made = await course({ title: 'Not yet', places: 0 })
    const [lists, plain] = [await form(signUp(waitingList)), await form()]
    const pick = choiceId(made)
    expect(await send(lists, [pick])).toMatchObject({ ok: true, booking: 'waiting' })
    expect(await send(plain, [pick])).toMatchObject({ ok: false, answers: { course: { code: 'choiceFull' } } })
    await change(made.id, { places: 1 })
    expect(await decide((await responses(lists))[0], 'confirmed')).toMatchObject({ booking: 'confirmed' })
  })
})

describe('a course that takes no new people', () => {
  async function busy(more: object = {}) {
    const made = await course({ title: 'Closing', places: 1, ...more })
    const id = await form(signUp(waitingList))
    const pick = (await ids(id)).find((one) => one.startsWith(String(made.id)))!
    await send(id, [pick]); await send(id, [pick]); await send(id, [pick])
    const [first, second, third] = await responses(id)
    return { made, id, pick, first, second, third }
  }
  it.each([
    ['is closed', ({ made }: any) => change(made.id, { open: false })],
    ['is not published anymore', ({ made }: any) => change(made.id, { _status: 'draft' })],
    ['is in the trash', ({ made }: any) => change(made.id, { deletedAt: new Date().toISOString() })],
    ['is deleted', ({ made }: any) => site.payload.delete({ collection: 'courses', id: made.id, overrideAccess: true } as never)],
  ])('still has its places for those who wait when it %s, and no more', async (_, close) => {
    const all = await busy()
    await close(all)
    expect(await ids(all.id)).not.toContain(all.pick)
    expect(await send(all.id, [all.pick])).toMatchObject({ ok: false })
    expect(await decide(all.second, 'confirmed')).toMatchObject({ error: 'full' })
    expect(await decide(all.first, 'canceled')).toMatchObject({ ok: true })
    expect(await decide(all.second, 'confirmed')).toMatchObject({ booking: 'confirmed' })
    // Gone doesn't mean without a limit.
    expect(await decide(all.third, 'confirmed')).toMatchObject({ error: 'full' })
    expect(await decide(all.third, 'confirmed', { over: true })).toMatchObject({ booking: 'confirmed' })
  })

  it('isn’t mistaken for a newer one with the same number', async () => {
    const made = await course({ title: 'Old', places: 1 })
    const id = await form()
    const old = (await ids(id)).find((one) => one.startsWith(String(made.id)))!
    await send(id, [old])
    await site.payload.delete({ collection: 'courses', id: made.id, overrideAccess: true } as never)
    const again = await course({ title: 'New', places: 1 })
    const pick = (await offered(id)).choices.find(({ label }) => label === 'New')!.id
    if (databaseName === 'sqlite') expect(again.id).toBe(made.id)
    expect(pick).not.toBe(old)
    expect(await send(id, [pick])).toMatchObject({ booking: 'confirmed' })
    expect(await send(id, [old])).toMatchObject({ ok: false })
  })
})

describe('two documents whose choices have the same id', () => {
  it('are both left out, because nobody could tell them apart', async () => {
    const slugged: CollectionConfig = { slug: 'slugged', admin: { useAsTitle: 'title' }, access: { read: () => true }, fields: [{ name: 'id', type: 'text', required: true }, { name: 'title', type: 'text' }, { name: 'parts', type: 'json' }] }
    const own = await createSite({ submissions: { rateLimit: false }, choiceSources: [{ name: 'courses', collection: 'slugged', sort: 'title', places: () => 1, choices: (doc) => (doc.parts ? doc.parts.map((id: string) => ({ id, label: `${doc.title} ${id}` })) : { label: doc.title }) }] }, { collections: [slugged] })
    const logged: string[] = []
    own.payload.logger.error = ((entry: { msg: string }) => { logged.push(entry.msg) }) as never
    for (const data of [{ id: 'pottery', title: 'Pottery', parts: ['advanced', 'basic'] }, { id: 'pottery_advanced', title: 'Advanced week' }]) await own.payload.create({ collection: 'slugged', data, ...full } as never)
    expect(await ids(await form(signUp(), {}, own), own)).toEqual(['pottery_basic'])
    expect(logged.join()).toContain('“pottery_advanced”')
  })
})

describe('what a source says', () => {
  it('counts who is already in an evening that gets a limit later', async () => {
    let places: number | undefined
    const own = await build({ choiceSources: [{ ...source, places: () => null, choices: (doc) => doc.evenings.map((evening: any) => ({ id: evening.id, label: evening.name, ...(places && { places }) })) }] })
    await course({ evenings: [{ name: 'Monday' }] }, own)
    const id = await form(signUp(), {}, own)
    const [monday] = await ids(id, own)
    await send(id, [monday!], {}, own); await send(id, [monday!], {}, own)
    places = 2
    expect(await send(id, [monday!], {}, own)).toMatchObject({ ok: false })
    places = 3
    expect(await send(id, [monday!], {}, own)).toMatchObject({ booking: 'confirmed' })
  })

  it.each([
    ['two choices with one id', () => [{ id: 'a', label: 'A', places: 1 }, { id: 'a', label: 'B', places: 5 }], 'twice'],
    ['two choices without one', () => [{ label: 'A' }, { label: 'B' }], 'twice'],
    ['places for a choice without an id', () => ({ label: 'A', places: 1 }), 'needs an id'],
    ['no text', () => ({ label: '' }), 'has no text'],
    ['only empty texts', () => ({ label: { en: '', de: null } }), 'has no text'],
    ['a text that is too long', () => ({ label: 'x'.repeat(2000) }), 'is longer than'],
  ])('leaves out a document that gives %s, and says so in the log', async (_, choices, says) => {
    const own = await build({ choiceSources: [{ ...source, choices: (doc) => (doc.title === 'Fine' ? { label: doc.title } : choices() as never) }] })
    const said = vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    await course({ title: 'Fine' }, own); await course({ title: 'Wrong' }, own)
    expect((await offered(await form(signUp(), {}, own), own)).choices.map(({ label }) => label)).toEqual(['Fine'])
    expect(JSON.stringify(said.mock.calls)).toContain(says)
  })

  it('is only offered when it says how many places there are', async () => {
    // An empty number is null in SQL and missing on MongoDB. So a site says `doc.places ?? null` when that means no limit.
    const wrong = await build({ choiceSources: [{ ...source, places: (doc) => doc.seats }] })
    const said = vi.spyOn(wrong.payload.logger, 'error').mockImplementation(() => {})
    await course({ places: 4 }, wrong)
    expect((await offered(await form(signUp(), {}, wrong), wrong)).choices).toEqual([])
    expect(JSON.stringify(said.mock.calls)).toContain('how many places there are')
  })

  it('leaves out what visitors can’t read, and counts places they can’t see', async () => {
    const hidden = { ...courses, access: { read: ({ req }: any) => (req.user ? true : { title: { not_equals: 'Secret' } }) } }
    const own = await createSite({ choiceSources: [source] }, { collections: [hidden] })
    await course({ title: 'Secret', places: 5 }, own)
    await course({ title: 'Draft', places: 5, _status: 'draft' }, own)
    await course({ title: 'Open', places: 1 }, own)
    const id = await form(signUp(), {}, own)
    expect((await offered(id, own)).choices.map(({ label }) => label)).toEqual(['Open'])
    const [pick] = await ids(id, own)
    await send(id, [pick!], {}, own)
    expect(await send(id, [pick!], {}, own)).toMatchObject({ ok: false })
    expect(JSON.stringify(await getLiveForm(own.payload, id))).not.toMatch(/Secret|Draft|"places":\{"max/)
  })

  it('never shows what a document became after visitors could still read it', async () => {
    const open = { ...courses, access: { read: () => ({ title: { equals: 'Public' } }) } }
    for (const timestamps of [true, false]) {
      const own = await createSite({ choiceSources: [{ ...source, where: undefined }] }, { collections: [{ ...open, timestamps }] })
      const said = vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
      const made = await course({ title: 'Public', places: 5 }, own)
      const id = await form(signUp(), {}, own)
      const real = own.payload.find
      vi.spyOn(own.payload, 'find').mockImplementation((async (args: any) => {
        const found = await real.call(own.payload, args)
        // The question what visitors can read has just been answered.
        if (args.collection === 'courses' && args.overrideAccess === false) await own.payload.db.updateOne({ collection: 'courses', id: made.id, data: { title: 'Not for you', ...(timestamps && { updatedAt: new Date(Date.now() + 5).toISOString() }) } } as never)
        return found
      }) as never)
      expect(JSON.stringify(await getLiveForm(own.payload, id))).not.toContain('Not for you')
      if (!timestamps) expect(JSON.stringify(said.mock.calls)).toContain('timestamps')
    }
  })

  it('closes the form when it can’t be asked, instead of offering nothing', async () => {
    const own = await build({ choiceSources: [{ ...source, where: () => { throw new Error('down') } }] })
    const said = vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    const id = await form(signUp(), {}, own)
    expect(await getLiveForm(own.payload, id)).toBeNull()
    expect(JSON.stringify(said.mock.calls)).toContain('can’t be looked up')
  })

  it('has to be one that the site has', async () => {
    const other = JSON.parse(JSON.stringify(signUp()).replace('"choicesFrom":"courses"', '"choicesFrom":"trips"'))
    await expect(form(other)).rejects.toMatchObject({ message: expect.stringContaining('no longer has the source “trips”') })
  })
})

describe('a question whose answers only some people may see', () => {
  const restrict = (definition: FormDefinition): FormDefinition => { const copy = structuredClone(definition); copy.pages[0]!.questions[2]!.restricted = true; return copy }
  it('can’t take choices from a collection, because how full they are would tell', async () => {
    const own = await build({ access: { readRestricted: () => true } })
    await expect(form(restrict(signUp()), {}, own)).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('can’t have choices that can be full') }] } })
  })

  it('doesn’t let anyone past the limit who opened the form before it was restricted', async () => {
    const own = await build({ access: { readRestricted: () => true } })
    await course({ places: 1 }, own)
    const id = await form(signUp(), {}, own)
    const [pick] = await ids(id, own)
    expect(await send(id, [pick!], {}, own)).toMatchObject({ booking: 'confirmed' })
    // Typed choices from now on, for the team only.
    const typed = restrict(signUp())
    typed.pages[0]!.questions[2]!.settings = { choices: [{ id: 'a', label: 'A' }] }
    await publish(id, typed, {}, own)
    const old = async (picks: string[]) => (await own.submit(id, { ...(picks.length && { shown: { course: { [picks[0]!]: { label: 'Pottery' } } } }), version: 1, answers: { email: 'late@example.com', ...(picks.length && { course: picks }) } })).body
    expect(await old([pick!])).toEqual({ ok: false, error: 'formChanged' })
    expect(await responses(id, own)).toHaveLength(1)
    // Whoever picked nothing isn't kept waiting for it.
    expect(await old([])).toMatchObject({ ok: true })
  })
})

describe('the builder', () => {
  const choices = async (id: unknown, as: string | undefined = site.tokens.editor, on = site) => await on.request('GET', `/forms/${id}/choices`, undefined, { as })

  it('gets what each source offers, before anything is published, and nobody else does', async () => {
    const made = await course({ title: 'In the builder', places: 3 })
    const closed = await course({ title: 'Not on offer', open: false })
    const { id } = await site.payload.create({ collection: 'forms', data: { title: 'Draft', definition: typed(), _status: 'draft' }, draft: true, ...full } as never) as any
    const { status, body } = await choices(id)
    expect(status).toBe(200)
    expect(body.sources.courses.choices).toContainEqual({ id: choiceId(made), label: 'In the builder' })
    // No places, and nothing about others.
    expect(JSON.stringify(body)).not.toMatch(/places|Not on offer/)
    expect(JSON.stringify(body)).not.toContain(choiceId(closed))
    expect((await site.request('GET', `/forms/${id}/choices`)).status).toBe(404)
    expect((await choices(id, site.tokens.customer)).status).toBe(404)
  })

  it('is only for those who build forms, also where everyone may read them', async () => {
    const own = await build({ choiceSources: [{ ...source, price: () => 98765 }], overrides: { forms: (forms) => ({ ...forms, access: { ...forms.access, read: () => true } }) } })
    await course({}, own)
    const id = await form(typed(), {}, own)
    expect((await choices(id, own.tokens.customer, own)).status).toBe(404)
    expect(JSON.stringify((await choices(id, own.tokens.editor, own)).body)).toContain('98765')
  })

  it('hears which source can’t be looked up, without the reason', async () => {
    const own = await build({ choiceSources: [source, { ...source, name: 'broken', where: () => { throw new Error('secret') } }] })
    vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    const id = await form(typed(), {}, own)
    const { body } = await choices(id, own.tokens.editor, own)
    expect(body.sources).toMatchObject({ courses: { choices: [] }, broken: { problem: 'The choices couldn’t be looked up. Ask your developer to look at the log.' } })
    const broken = signUp(); broken.pages[0]!.questions[2]!.settings = { choicesFrom: 'broken' }
    const tested = (await own.request('POST', `/forms/${id}/test`, { definition: broken, answers: {} }, { as: own.tokens.editor })).body
    expect(tested).toMatchObject({ ok: false, error: 'unavailable', message: body.sources.broken.problem })
    expect(JSON.stringify([body, tested])).not.toContain('secret')
  })

  it('tests a form that isn’t published with what is on offer now', async () => {
    const made = await course({ title: 'To test' })
    const id = await form(typed())
    const test = async (pick: string) => (await site.request('POST', `/forms/${id}/test`, { definition: signUp(), answers: { email: 'a@example.com', course: [pick] } }, { as: site.tokens.editor })).body
    expect(await test(choiceId(made))).toEqual({ ok: true })
    expect(await test('gone')).toMatchObject({ ok: false })
    expect(await responses(id)).toHaveLength(0)
  })

  it('can give links that name one choice for good', async () => {
    const made = await course({ title: 'Linked', evenings: [{ name: 'Monday' }] })
    const whole = await course({ title: 'Whole' })
    const offers = await ids(await form())
    expect(offers).toEqual(expect.arrayContaining([choiceId(made, made.evenings[0].id), choiceId(whole)]))
    // Read with a `select` that leaves it out, every link would say that the course is gone.
    expect(() => choiceId({ id: 1 })).toThrow('`createdAt`')
    expect(choiceId({ id: 'a1b2' })).toBe('a1b2')
  })
})

describe('several tenants', () => {
  let own: Site
  beforeAll(async () => {
    own = await build({ choiceSources: [{ ...source, tenant: 'tenant' }], overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, { name: 'tenant', type: 'text' }] }) } })
  })
  it('have registers of their own, and only offer what is theirs', async () => {
    await course({ title: 'Of a', tenant: 'a', places: 1 }, own)
    await course({ title: 'Of b', tenant: 'b', places: 1 }, own)
    const [a, b] = [await form(signUp(), { tenant: 'a' }, own), await form(signUp(), { tenant: 'b' }, own)]
    expect([(await offered(a, own)).choices, (await offered(b, own)).choices].map((all) => all.map(({ label }) => label))).toEqual([['Of a'], ['Of b']])
    await send(a, await ids(a, own), {}, own)
    expect((await rows(own)).filter(({ home }) => !home).map(({ id }) => id).sort()).toEqual(['shared/main/a', 'shared/main/b'])
    await expect(form(signUp(), {}, own)).rejects.toMatchObject({ message: expect.stringContaining('Choose whose form this is') })
  })

  it('don’t get the places of a course again that moves to another one', async () => {
    const made = await course({ title: 'Moving', tenant: 'a', places: 1 }, own)
    const [a, b] = [await form(signUp(waitingList), { tenant: 'a' }, own), await form(signUp(), { tenant: 'b' }, own)]
    const pick = (await ids(a, own)).find((one) => one.startsWith(String(made.id)))!
    await send(a, [pick], {}, own)
    // Straight in the database, so that no hook can notice.
    await own.payload.db.updateOne({ collection: 'courses', id: made.id, data: { tenant: 'b' } } as never)
    const said = vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    expect(await ids(b, own)).not.toContain(pick)
    // Someone will look for the reason.
    expect(JSON.stringify(said.mock.calls)).toContain(`courses/${pick}`)
    expect(await send(b, [pick], {}, own)).toMatchObject({ ok: false })
    expect(await ids(a, own)).not.toContain(pick)
    // One that nobody signed up for can move.
    const free = await course({ title: 'Free', tenant: 'a', places: 1 }, own)
    await change(free.id, { tenant: 'b' }, own)
    expect((await offered(b, own)).choices.map(({ label }) => label)).toContain('Free')
  })

  it('can’t take over a form that shares a register', async () => {
    const id = await form(signUp(), { tenant: 'a' }, own)
    await expect(publish(id, signUp(), { tenant: 'b' }, own)).rejects.toMatchObject({ message: expect.stringContaining('counted for someone else') })
    vi.spyOn(own.payload.logger, 'error').mockImplementation(() => {})
    await own.payload.db.updateOne({ collection: 'forms', id, data: { tenant: 'b' } } as never)
    expect(await getLiveForm(own.payload, id)).toBeNull()
  })
})

describe('looking for what a crash left behind', () => {
  it('never removes someone who became old enough while it looked', async () => {
    const { id } = await course({ title: 'Edge', places: 2 })
    const [one, two] = [await form(), await form()]
    const pick = (await ids(one)).find((found) => found.startsWith(String(id)))!
    await send(one, [pick]); await send(one, [pick])
    const [first, second] = await responses(one)
    const shared = (await rows()).find((row) => row.id === 'shared/main/')
    const now = Date.now()
    const taken = Object.fromEntries(Object.entries(shared.ledger.taken).filter(([who]) => [first.id, second.id].includes(who)).map(([who, entry]: any) => [who, { ...entry, at: who === first.id ? now - 650_000 : now - 599_995 }]))
    await site.payload.db.updateOne({ collection: 'form-places', id: 'shared/main/', data: { revision: shared.revision + 1, ledger: { ...shared.ledger, taken } } } as never)
    vi.useFakeTimers({ toFake: ['Date'], now })
    const real = site.payload.find
    vi.spyOn(site.payload, 'find').mockImplementation((async (args: any) => {
      const found = await real.call(site.payload, args)
      if (args.collection === 'form-responses' && JSON.stringify(args.where).includes(first.id)) vi.setSystemTime(now + 10)
      return found
    }) as never)
    await runFormTasks(site.payload)
    expect(Object.keys((await ledger()).taken).sort()).toEqual([first.id, second.id].sort())
    expect(await send(two, [pick])).toMatchObject({ ok: false })
  })
})

describe('when a server stops halfway', () => {
  it('at any write, no place is given twice, and none is lost', async () => {
    const followUps: FollowUp[] = [{ id: 'f', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New', message: 'Hello', for: 'everyone' }]
    site.payload.sendEmail = vi.fn() as never
    vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
    const seen = new Set<string>()
    for (let stop = 1; stop <= 12; stop++) {
      const { id } = await course({ title: `Stop ${stop}`, places: 1 })
      const forms = [await form(signUp(), { followUps }), await form()]
      const pick = (await ids(forms[0])).find((one) => one.startsWith(String(id)))!
      await ids(forms[1])
      const shown = await shownFor(forms[0], [pick])
      let writes = 0
      const { db } = site.payload
      const spies = (['create', 'updateOne'] as const).map((name) => {
        const real = db[name] as (...args: unknown[]) => Promise<unknown>
        return vi.spyOn(db, name).mockImplementation((async (...args: any[]) => {
          writes++
          // From this one on, nothing gets through, as when the process is gone.
          if (writes >= stop) { if (writes === stop) seen.add(`${name} ${args[0].collection}`); throw new Error('stopped') }
          return real.apply(db, args)
        }) as never)
      })
      await site.submit(forms[0], { ...shown, answers: { email: 'first@example.com', course: [pick] } }).catch(() => undefined)
      spies.forEach((spy) => spy.mockRestore())
      const early = await send(forms[1], [pick])
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 })
      await runFormTasks(site.payload)
      const after = await send(forms[1], [pick])
      const people = await confirmed(forms)
      expect(people, `stopped at write ${stop}: ${JSON.stringify([early, after])}`).toBe(1)
      vi.useRealTimers()
    }
    expect(seen).toContain('create form-responses')
    expect(seen).toContain('updateOne form-places')
    expect(seen).toContain('updateOne form-responses')
  }, 60_000)
})

describe('the sums', () => {
  it('are all that opening a form reads, and say the same as the register', async () => {
    const own = await build({ responses: { encrypt: true } })
    const { id: made } = await course({ title: 'Private', places: 3 }, own)
    const id = await form(signUp({ places: { max: 5, waitingList: true, showLeft: true } }), {}, own)
    const [pick] = await ids(id, own)
    await send(id, [pick!], {}, own); await send(id, [pick!], {}, own)
    // Long enough after publishing that nobody can turn up late.
    later(11)
    await getLiveForm(own.payload, id)
    const reads = vi.spyOn(own.payload, 'findByID')
    expect((await getLiveForm(own.payload, id))!.places).toEqual({ full: [], left: { form: 3, [`course:${pick}`]: 1 } })
    const registers = reads.mock.calls.map(([args]) => args as any).filter(({ collection }) => collection === 'form-places')
    expect(registers.every(({ select }) => select && !select.ledger)).toBe(true)
    const [shared] = (await rows(own)).filter((row) => row.id === 'shared/main/')
    expect(Object.keys(shared.totals)).toEqual(['encrypted'])
    // What someone picked is as private in the database as their answers.
    expect(JSON.stringify([...await rows(own), ...(await own.payload.db.find({ collection: 'form-responses' } as never) as any).docs])).not.toContain(`course:${pick}`)
    expect(made).toBeTruthy()
  })
})
