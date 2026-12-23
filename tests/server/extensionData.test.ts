import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { FormDefinition, QuestionType, ServerExtension } from '../../src/index.js'
import { createSite, definition, type Site } from './fixture.js'

const row: QuestionType<number> = { name: 'row', kind: 'number', settings: { rows: (value) => (Number.isInteger(value) ? undefined : 'must be a whole number') }, parse: (value, { rows }: { rows: number }) => (typeof value === 'number' && value <= rows ? { value } : { error: { code: 'noSuchRow' } }) }
// Keeps what it doesn't know, as a careless one would.
const ran = vi.fn()
let site: Site
/** Version 2 keeps `lists`, a role as an object, and `rows`. Version 1 kept `list`, a word and `count`. */
const crm: ServerExtension<{ lists: string[] }> = {
  name: 'crm', version: 2, questionTypes: [row],
  migrate: {
    form: (settings) => { if (settings.list === 'broken') throw new Error('Can’t read this'); return { lists: [settings.list] } },
    question: (role, from) => (role === 'none' ? undefined : { role, from }),
    type: ({ count, ...rest }, _, type) => ({ ...rest, rows: type === 'row' ? count : 0 }),
  },
  actions: [{ name: 'note', label: 'Note', run: async ({ settings }) => { ran(settings) } }],
}
const seats = (settings: Record<string, unknown>, extensions?: Record<string, unknown>, versions?: Record<string, number>): FormDefinition =>
  // As JSON, because MongoDB would store something undefined as null.
  JSON.parse(JSON.stringify({ pages: [{ id: 'p', questions: [{ id: 'r', type: 'crm/row', label: 'Row', settings, extensions }, { id: 'email', type: 'email', label: 'Email', extensions: { crm: 'none' } }] }], versions }))
const old = seats({ count: 5 }, { crm: 'seat' }, { crm: 1 })
const fresh = { rows: 5 }
const followUps = [{ id: 'f', type: 'action', action: 'crm/note' }]

beforeAll(async () => { site = await createSite({ extensions: [crm] }) })
const full = { overrideAccess: true, depth: 0 } as const
const read = async (id: number | string, collection = 'forms') => (await site.payload.findByID({ collection, id, ...full } as never)) as any
const versionOf = async (form: number | string) => (await site.payload.find({ collection: 'form-versions', where: { form: { equals: form } }, sort: '-number', ...full } as never)).docs as any[]
/** What is really in the database, without any hook. */
const raw = async (collection: string, id: number | string) => (await site.payload.db.findOne({ collection, where: { id: { equals: id } } } as never)) as any
/** A form from before the update, as the database would still have it. */
const oldForm = async (settings: unknown = { crm: { list: 'A' }, $versions: { crm: 1 } }, stored: unknown = old) => {
  const { id } = await site.createForm({ definition: seats(fresh), extensions: { crm: { lists: ['x'] } }, followUps })
  const [version] = await versionOf(id)
  for (const [collection, doc] of [['forms', id], ['form-versions', version.id]] as const) await site.payload.db.updateOne({ collection, id: doc, data: { definition: stored, extensions: settings } } as never)
  // Payload keeps drafts and what was saved before in a table of their own, and starts from there.
  const { docs: [saved] } = await site.payload.db.findVersions({ collection: 'forms', where: { parent: { equals: id } }, sort: '-updatedAt', limit: 1 } as never) as any
  await site.payload.db.updateVersion({ collection: 'forms', id: saved.id, versionData: { ...saved, version: { ...saved.version, definition: stored, extensions: settings } } } as never)
  return { id, version: version.id as number }
}

describe('what an older version of an extension stored', () => {
  it('is brought up to date when it is read, and stays as it was in the database', async () => {
    const { id, version } = await oldForm()
    for (const doc of [await read(id), await read(version, 'form-versions')]) {
      expect(doc.definition.versions).toEqual({ crm: 2 })
      expect(doc.definition.pages[0].questions[0]).toMatchObject({ settings: { rows: 5 }, extensions: { crm: { role: 'seat', from: 1 } } })
      // Nothing is left of what it didn't want to keep.
      expect(doc.definition.pages[0].questions[1]).not.toHaveProperty('extensions')
      expect(doc.extensions).toEqual({ crm: { lists: ['A'] }, $versions: { crm: 2 } })
    }
    const live = await site.request('GET', `/forms/${id}/live`)
    expect(live.body.definition.pages[0].questions[0].settings).toEqual({ rows: 5 })
    expect((await site.submit(id, { answers: { r: 9 } })).body.answers).toEqual({ r: { code: 'crm/noSuchRow' } })
    expect((await site.submit(id, { answers: { r: 3 } })).body).toEqual({ ok: true })
    expect(ran).toHaveBeenLastCalledWith({ lists: ['A'] })
    expect((await raw('form-versions', version)).definition).toEqual(JSON.parse(JSON.stringify(old)))
  })

  it('doesn’t count as a change, and is stored in the new shape with the next one', async () => {
    const { id, version } = await oldForm()
    await site.payload.update({ collection: 'forms', id, data: { title: 'Other', _status: 'published' }, ...full } as never)
    expect((await versionOf(id)).map((doc) => doc.id)).toEqual([version])
    expect((await raw('forms', id)).definition.versions).toEqual({ crm: 2 })
    expect((await raw('forms', id)).extensions).toEqual({ crm: { lists: ['A'] }, $versions: { crm: 2 } })
  })

  it('is recognized without a number: old when it comes from the database, new when someone sends it', async () => {
    const { id } = await oldForm({ crm: { list: 'B' } }, seats({ count: 7 }))
    expect((await read(id)).definition.pages[0].questions[0].settings).toEqual({ rows: 7 })
    expect((await read(id)).extensions.crm).toEqual({ lists: ['B'] })
    const sent = await site.createForm({ definition: seats(fresh), extensions: { crm: { lists: ['C'] } } })
    expect((await raw('forms', sent.id)).extensions).toEqual({ crm: { lists: ['C'] }, $versions: { crm: 2 } })
  })

  it('is understood when a builder that was open since before the update uses the extension for the first time', async () => {
    const { id } = await site.createForm({ extensions: null })
    // What the builder sends: the versions its page was loaded with, also of what isn't used.
    const change = { definition: { ...definition, versions: { crm: 1 } }, extensions: { crm: { list: 'E' }, $versions: { crm: 1 } }, _status: 'published' }
    expect((await site.request('PATCH', `/forms/${id}?draft=false`, change, { as: site.tokens.editor })).status).toBe(200)
    expect((await raw('forms', id)).extensions).toEqual({ crm: { lists: ['E'] }, $versions: { crm: 2 } })
    expect((await raw('forms', id)).definition).not.toHaveProperty('versions')
  })

  it('is understood when a builder that was open since before the update saves it', async () => {
    const { id } = await site.createForm({ definition: old, extensions: { crm: { list: 'D' }, $versions: { crm: 1 } } })
    expect((await raw('forms', id)).definition.pages[0].questions[0].settings).toEqual({ rows: 5 })
    expect((await raw('forms', id)).extensions.crm).toEqual({ lists: ['D'] })
  })

  it('forgets the number with the last thing it stood for', async () => {
    const { id } = await oldForm({ $versions: { crm: 1, gone: 3 }, gone: true }, { ...definition, versions: { crm: 1, gone: 3 } })
    expect((await read(id)).definition.versions).toEqual({ gone: 3 })
    expect((await read(id)).extensions).toEqual({ gone: true, $versions: { gone: 3 } })
  })

  it.each([
    ['a newer version', { crm: { sets: 1 }, $versions: { crm: 3 } }, old], ['a newer version in the form itself', null, seats(fresh, undefined, { crm: 3 })], ['something it can’t read', { crm: { list: 'broken' }, $versions: { crm: 1 } }, old],
  ])('closes the form and keeps it from being published for %s, and changes nothing', async (_, settings, stored) => {
    const { id, version } = await oldForm(settings, stored)
    expect((await site.request('GET', `/forms/${id}/live`)).status).toBe(410)
    await expect(site.payload.update({ collection: 'forms', id, data: { title: 'New', _status: 'published' }, ...full } as never)).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('“crm”') }] } })
    expect((await raw('form-versions', version)).extensions ?? null).toEqual(settings)
  })
})

it('doesn’t take an empty note about versions for a change', async () => {
  const plain = await createSite()
  const { id } = await plain.createForm()
  const definition = ((await plain.payload.findByID({ collection: 'forms', id, ...full } as never)) as any).definition
  for (const [index, versions] of [{}, undefined, {}].entries()) {
    const followUps = [{ id: 'f', type: 'email', to: { addresses: [`new${index}@example.com`] }, subject: 'Hi', message: 'Hi' }]
    await plain.payload.update({ collection: 'forms', id, data: { definition: { ...definition, versions }, extensions: versions && { $versions: versions }, followUps, _status: 'published' }, ...full } as never)
    const { docs } = await plain.payload.find({ collection: 'form-versions', ...full } as never) as any
    expect(docs).toMatchObject([{ number: 1, followUps }])
  }
})

describe('settings that aren’t valid after an update', () => {
  const live = async (id: number | string) => (await site.request('GET', `/forms/${id}/live`)).status
  it.each([['of the wrong kind', { count: '5' }], ['that aren’t known anymore', { count: 5, keep: true }]])('close the live form when they are %s, and an editor can still repair them', async (_, settings) => {
    const { id } = await oldForm(null, seats(settings, undefined, { crm: 1 }))
    expect(await live(id)).toBe(410)
    // The draft is up to date, only not finished. That is what publishing checks.
    expect((await read(id)).definition.versions).toEqual({ crm: 2 })
    await expect(site.payload.update({ collection: 'forms', id, data: { _status: 'published' }, ...full } as never)).rejects.toThrow('Definition')
    await site.payload.update({ collection: 'forms', id, data: { definition: seats(fresh, undefined, { crm: 2 }), _status: 'published' }, ...full } as never)
    expect(await live(id)).toBe(200)
  })
  const raw2 = async (at: Site, id: number | string) => ((await at.payload.db.findOne({ collection: 'form-versions', where: { id: { equals: id } } } as never)) as any).definition
  it('are kept when the extension forgets to return them', async () => {
    const other = await createSite({ extensions: [{ ...crm, migrate: { ...crm.migrate, type: (() => undefined) as never } }] })
    const { id } = await other.createForm({ definition: seats(fresh) })
    const old = seats({ count: 5 }, undefined, { crm: 1 })
    const { docs: [version] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
    await other.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: old } } as never)
    expect((await other.request('GET', `/forms/${id}/live`)).status).toBe(410)
    const { docs: [after] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
    expect(after.definition).toMatchObject({ pages: [{ questions: [{ settings: { count: 5 }, unreadable: 'its settings could not be brought up to date' }, {}] }] })
    // Nothing was written, so a corrected extension finds what it needs.
    expect(await raw2(other, version.id)).toEqual(old)
  })
  it('leave past answers as they were, and close the form when the check itself fails', async () => {
    const pick = (fails: boolean) => ({ ...row, name: 'pick', kind: 'choice' as const, settings: { choices: (value: unknown) => { if (fails) throw new Error(); return Array.isArray(value) && value.length ? undefined : 'needs one' } }, parse: (value: unknown) => ({ value: value as string }), format: (value: unknown, { choices }: { choices: { id: string; label: string }[] }) => choices.find(({ id }) => id === value)?.label ?? String(value) })
    for (const fails of [false, true]) {
      let broken = false
      const type = pick(false)
      const other = await createSite({ extensions: [{ name: 'rooms', version: 2, questionTypes: [{ ...type, settings: { choices: (value) => (broken && fails ? pick(true) : type).settings.choices(value) } }], migrate: { type: () => ({ choices: [] }) } }] })
      const definition = { pages: [{ id: 'p', questions: [{ id: 'room', type: 'rooms/pick', label: 'Room', settings: { choices: [{ id: 'r01', label: 'Garden Room' }] } }] }] }
      const { id } = await other.createForm({ definition })
      await other.submit(id, { answers: { room: 'r01' } })
      const { docs: [version] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
      if (!fails) await other.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: { ...definition, versions: { rooms: 1 } } } } as never)
      broken = true
      expect((await other.request('GET', `/forms/${id}/live`)).status).toBe(410)
      expect((await other.text(`/forms/${id}/export`, other.tokens.editor)).body).toContain('Garden Room')
    }
  })
  it('of one question don’t take the others along', async () => {
    const mail = vi.fn()
    const label = (value: unknown, { choices }: any) => { if (!choices[0]?.text) throw new Error('Old'); return choices.find(({ id }: any) => id === value)?.text }
    const pick: QuestionType<string> = { name: 'pick', kind: 'choice', settings: { choices: (value) => (Array.isArray(value) && value.length ? undefined : 'needs one') }, parse: (value) => ({ value: value as string }), format: label }
    const other = await createSite({ extensions: [{ name: 'rooms', version: 2, questionTypes: [pick], migrate: { type: ({ choices }: any) => ({ choices: choices[0].id === 'r01' ? [] : choices.map(({ id, label }: any) => ({ id, text: label })) }) } }] })
    other.payload.sendEmail = mail
    const make = (key: string) => ({ pages: [{ id: 'p', questions: [{ id: 'hall', type: 'rooms/pick', label: 'Hall', settings: { choices: [{ id: 'h01', [key]: 'Banquet Hall' }] } }, { id: 'room', type: 'rooms/pick', label: 'Room', settings: { choices: [{ id: 'r01', [key]: 'Garden Room' }] } }] }] })
    const to = { addresses: ['a@example.com'] }
    const { id } = await other.createForm({ definition: make('text'), followUps: [{ id: 'a', type: 'email', to, subject: 'Hall', message: '{{hall}}' }, { id: 'b', type: 'email', to, subject: 'Room', message: '{{room}}' }] })
    mail.mockRejectedValue(new Error('Down'))
    await other.submit(id, { answers: { hall: 'h01', room: 'r01' } })
    const { docs: [version] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
    await other.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: { ...make('label'), versions: { rooms: 1 } } } } as never)
    mail.mockReset()
    expect((await other.request('GET', `/forms/${id}/live`)).status).toBe(410)
    expect((await other.text(`/forms/${id}/export`, other.tokens.editor)).body).toContain('Banquet Hall')
    const { docs } = await other.payload.find({ collection: 'form-deliveries', ...full } as never) as any
    for (const { id, response } of docs) await other.request('POST', `/form-responses/${response}/follow-ups/${id}/retry`, undefined, { as: other.tokens.editor })
    expect(mail.mock.calls.map(([{ subject, text }]) => [subject, text])).toEqual([['Hall', 'Banquet Hall']])
  })
  it('close the form too when only the type became stricter, and none at all are fine', async () => {
    const limit = vi.fn((value: unknown): string | undefined => ((value as number) <= 9 ? undefined : 'must be less'))
    const other = await createSite({ extensions: [crm], questionTypes: [{ ...row, name: 'crm/row', settings: { rows: limit } }] })
    const { id } = await other.createForm({ definition: seats({ rows: 4 }, undefined, { crm: 2 }) })
    const status = async () => (await other.request('GET', `/forms/${id}/live`)).status
    expect(await status()).toBe(200)
    limit.mockImplementation((value) => ((value as number) <= 3 ? undefined : 'must be 3 or less'))
    expect(await status()).toBe(410)
    const { docs: [version] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
    await other.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: seats(null as never, undefined, { crm: 2 }) } } as never)
    expect(await status()).toBe(200)
  })
  it('also count when the extension says nothing about them, or the site has its own type there', async () => {
    const plain = { ...row, settings: { rows: (value: unknown) => ((value as number) <= 3 ? undefined : 'must be 3 or less') } }
    for (const options of [{ extensions: [{ ...crm, questionTypes: [plain], migrate: { form: crm.migrate!.form } }] }, { extensions: [crm], questionTypes: [{ ...plain, name: 'crm/row' }] }]) {
      const other = await createSite(options)
      const { id } = await other.createForm({ definition: seats({ rows: 2 }) })
      const { docs: [version] } = await other.payload.find({ collection: 'form-versions', ...full } as never) as any
      await other.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: seats(options.questionTypes ? { count: 9 } : { rows: 9 }, undefined, { crm: 1 }) } } as never)
      expect((await other.request('GET', `/forms/${id}/live`)).status).toBe(410)
    }
  })
})

describe('a follow-up that waits through an update', () => {
  const waiting = async (settings: unknown, followUp: object = followUps[0]!) => {
    const { id } = await site.createForm({ definition: seats(fresh), extensions: { crm: { lists: ['x'] } }, followUps })
    ran.mockImplementationOnce(() => { throw new Error('Down') })
    await site.submit(id, { answers: { r: 1 } })
    const { docs: [delivery] } = await site.payload.find({ collection: 'form-deliveries', where: { form: { equals: id } }, showHiddenFields: true, ...full } as never) as any
    expect(delivery.settings).toEqual({ version: 2, value: { lists: ['x'] } })
    await site.payload.db.updateOne({ collection: 'form-deliveries', id: delivery.id, data: { settings, followUp } } as never)
    ran.mockClear()
    await site.request('POST', `/form-responses/${delivery.response}/follow-ups/${delivery.id}/retry`, undefined, { as: site.tokens.editor })
    return read(delivery.id, 'form-deliveries')
  }
  it('gets its settings in the new shape', async () => {
    expect((await waiting({ version: 1, value: { list: 'Friday' } })).status).toBe('sent')
    expect(ran).toHaveBeenLastCalledWith({ lists: ['Friday'] })
  })
  it('stops visibly when they are from a newer version', async () => {
    expect(await waiting({ version: 3, value: {} })).toMatchObject({ status: 'waiting', error: expect.stringContaining('from version 3 of the extension "crm"') })
    expect(ran).not.toHaveBeenCalled()
  })
  it('stops visibly when it can’t read the form the response belongs to', async () => {
    const { id } = await site.createForm({ definition: seats(fresh), followUps })
    ran.mockImplementationOnce(() => { throw new Error('Down') })
    await site.submit(id, { answers: { r: 1 } })
    const [version] = await versionOf(id)
    await site.payload.db.updateOne({ collection: 'form-versions', id: version.id, data: { definition: seats(fresh, undefined, { crm: 3 }) } } as never)
    const { docs: [delivery] } = await site.payload.find({ collection: 'form-deliveries', where: { form: { equals: id } }, ...full } as never) as any
    ran.mockClear()
    await site.request('POST', `/form-responses/${delivery.response}/follow-ups/${delivery.id}/retry`, undefined, { as: site.tokens.editor })
    expect(await read(delivery.id, 'form-deliveries')).toMatchObject({ status: 'waiting', error: 'What these extensions keep in this form is from another version: crm.' })
    expect(ran).not.toHaveBeenCalled()
  })
  it('never goes to another extension with an action of the same name', async () => {
    expect(await waiting({ version: 1, value: {} }, { id: 'f', type: 'action', action: 'mailing-list/note' })).toMatchObject({ status: 'waiting', error: 'This site no longer offers this action.' })
    expect(ran).not.toHaveBeenCalled()
  })
})
