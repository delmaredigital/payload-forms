import { beforeAll, describe, expect, it, vi } from 'vitest'
import { people } from '../../dev/extensions/people/index.js'
import { formsPlugin, type FormAction, type FormDefinition, type QuestionType, type ServerExtension } from '../../src/index.js'
import { createSite, definition, relabeled, type Site } from './fixture.js'

const action = (name: string, run: FormAction['run'] = async () => {}): FormAction => ({ name, label: name, run })
const word: QuestionType<string> = { name: 'word', kind: 'text', parse: (value) => (typeof value === 'string' && !value.includes(' ') ? { value } : { error: { code: 'oneWord' } }) }
const asking = (extensions?: Record<string, unknown>): FormDefinition => {
  const copy = structuredClone(definition)
  copy.pages[0]!.questions[0]!.extensions = extensions
  return copy
}
const broken: QuestionType<string> = { ...word, name: 'broken', format: () => { throw new Error('Older shape') } }
const start = (...extensions: ServerExtension[]) => formsPlugin({ extensions })({ collections: [] } as never) as any

describe('setting up extensions', () => {
  it.each<[string, ServerExtension[], RegExp]>([
    ['a name that can’t be a key', [{ name: 'My Extension' }], /can't be the name of an extension/],
    ['a name every object has', [{ name: '__proto__' }], /can't be the name of an extension/],
    ['the same one twice', [{ name: 'a' }, { name: 'a' }], /"a" is there twice/],
    ['one question type from two', [{ name: 'a', questionTypes: [word] }, { name: 'b', questionTypes: [word] }], /"a" and "b" both add the question type "word"/],
    ['one action from two', [{ name: 'a', actions: [action('x')] }, { name: 'b', actions: [action('x')] }], /"a" and "b" both add the action "x"/],
    ['a config that gets lost', [{ name: 'a', config: () => undefined as never }], /`config` of the extension "a" has to return the config/],
  ])('refuses %s', (_, extensions, message) => { expect(() => start(...extensions)).toThrow(message) })

  it('refuses an action the site has too', () => {
    expect(() => formsPlugin({ extensions: [{ name: 'a', actions: [action('x')] }], followUps: { actions: [action('x')] } })({} as never)).toThrow(/in your own options and in the extension "a"/)
  })

  it('puts the admin parts around the panel, after what is there', () => {
    const config = { admin: { user: 'users', components: { providers: ['/mine#Mine'] } }, collections: [] } as never
    const extensions = [{ name: 'a', admin: '/a#A' }, { name: 'b' }]
    expect((formsPlugin({ extensions })(config) as any).admin).toEqual({ user: 'users', components: { providers: ['/mine#Mine', '/a#A'] } })
    expect((formsPlugin({ extensions, builder: false })(config) as any).admin.components.providers).toEqual(['/mine#Mine'])
  })

  it('lets extensions change collections in turn, and the site last', () => {
    const label = (text: string) => (collection: any) => ({ ...collection, labels: { singular: `${collection.labels.singular} ${text}` } })
    const config = formsPlugin({ extensions: [{ name: 'a', collections: { forms: label('a') } }, { name: 'b', collections: { forms: label('b') } }], overrides: { forms: label('site') } })({} as never) as any
    expect(config.collections[0].labels.singular).toBe('Form a b site')
  })
})

describe('an extension at work', () => {
  let site: Site
  const seen = vi.fn()
  let plans = 0
  const verify = vi.fn<NonNullable<ServerExtension['verify']>>(() => true)
  beforeAll(async () => {
    site = await createSite({
      extensions: [
        { name: 'crm', verify, actions: [action('note', async ({ settings, inputs }) => { seen(settings, inputs) })], check: ({ settings }) => (settings?.list === 'broken' ? [{ message: 'Choose another list.' }] : []) },
        { name: 'words', questionTypes: [word, broken], followUps: ({ settings }) => { if (settings === 'fail') throw new Error('Oh no'); if (settings === 'crm') return [{ id: 'n', type: 'action', action: 'note' }]; if (settings === 'fickle' && plans++) return [{ id: 'x', type: 'email' } as never]; return settings === 'odd' ? [{ id: 'x', type: 'action', action: 'gone' }] : [] } },
        people(),
      ],
    })
  })
  const versions = async (form: number | string) => (await site.payload.find({ collection: 'form-versions' as never, where: { form: { equals: form } }, overrideAccess: true })).docs as any[]
  const inbox = async (form: number | string) => (await site.payload.find({ collection: 'form-deliveries' as never, where: { form: { equals: form } }, depth: 0, overrideAccess: true })).docs as any[]

  it('gets what it keeps on the form, and visitors don’t', async () => {
    const form = await site.createForm({ extensions: { crm: { list: 'secret-list' } }, followUps: [{ id: 'f', type: 'action', action: 'note' }] })
    const live = await site.request('GET', `/forms/${form.id}/live`)
    expect(live.status).toBe(200)
    expect(JSON.stringify(live.body)).not.toContain('secret-list')
    expect((await site.request('GET', `/forms/${form.id}`)).status).toBe(403)
    expect((await site.submit(form.id, { answers: { email: 'a@example.com' }, token: 't' })).body).toEqual({ ok: true })
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ settings: { list: 'secret-list' }, token: 't', sending: 'response' }))
    expect(seen).toHaveBeenLastCalledWith({ list: 'secret-list' }, {})
  })

  it('tries again with the settings from when the response came in', async () => {
    const form = await site.createForm({ extensions: { crm: { list: 'A' } }, followUps: [{ id: 'f', type: 'action', action: 'note' }] })
    seen.mockImplementationOnce(() => { throw new Error('Down') })
    await site.submit(form.id, { answers: { email: 'a@example.com' } })
    await site.payload.update({ collection: 'forms' as never, id: form.id, data: { extensions: { crm: { list: 'B' } }, _status: 'published' } as never, overrideAccess: true })
    const [delivery] = await inbox(form.id)
    expect((await site.request('POST', `/form-responses/${delivery.response}/follow-ups/${delivery.id}/retry`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect(seen.mock.calls.slice(-2).map(([settings]) => settings)).toEqual([{ list: 'A' }, { list: 'A' }])
    // They can hold something private, so even people who read the inbox don't get them.
    const read = await site.request('GET', `/form-deliveries/${delivery.id}`, undefined, { as: site.tokens.editor })
    expect(read.status).toBe(200)
    expect(JSON.stringify(read.body)).not.toContain('"A"')
  })

  it('gives an action its own extension’s settings, whoever asked for it', async () => {
    const form = await site.createForm({ extensions: { crm: { list: 'mine' }, words: 'crm' } })
    expect((await versions(form.id))[0].automatic).toEqual([{ extension: 'crm', followUp: { id: 'n', type: 'action', action: 'note' } }])
    await site.submit(form.id, { answers: { email: 'a@example.com' } })
    expect(seen).toHaveBeenLastCalledWith({ list: 'mine' }, {})
  })

  it('never keeps a plan that wasn’t checked', async () => {
    await expect(site.createForm({ extensions: { words: 'fickle' } })).rejects.toThrow('The extension "words"')
  })

  it('shows what couldn’t be done when it is gone, instead of nothing', async () => {
    const form = await site.createForm()
    const [version] = await versions(form.id)
    await site.payload.update({ collection: 'form-versions' as never, id: version.id, data: { automatic: [{ extension: 'gone', followUp: { id: 'x', type: 'action', action: 'gone' } }] } as never, overrideAccess: true })
    expect((await site.submit(form.id, { answers: { email: 'a@example.com' } })).status).toBe(200)
    expect(await inbox(form.id)).toMatchObject([{ status: 'waiting', attempts: 1, error: 'This site no longer offers this action.', followUp: { action: 'gone' } }])
  })

  it('keeps hidden actions to itself', async () => {
    await expect(site.createForm({ followUps: [{ id: 'f', type: 'action', action: 'save-person', inputs: { email: 'email' } }] })).rejects.toThrow()
  })

  it('takes a response even when it can’t be written out nicely', async () => {
    const form = await site.createForm({ definition: { pages: [{ id: 'p', questions: [{ id: 'b', type: 'broken', label: 'B' }] }] } })
    expect((await site.submit(form.id, { answers: { b: 'word' } })).body).toEqual({ ok: true })
  })

  it('can refuse a response', async () => {
    const form = await site.createForm()
    verify.mockReturnValueOnce(false)
    expect(await site.submit(form.id, { answers: { email: 'a@example.com' } })).toMatchObject({ status: 403, body: { error: 'verificationFailed' } })
  })

  it('is always asked with the live settings, also about an older version', async () => {
    const form = await site.createForm({ extensions: { crm: { strict: false } } })
    await site.payload.update({ collection: 'forms' as never, id: form.id, data: { definition: relabeled('Your email'), extensions: { crm: { strict: true } }, _status: 'published' } as never, overrideAccess: true })
    expect((await site.submit(form.id, { version: 1, answers: { email: 'a@example.com' } })).status).toBe(200)
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ settings: { strict: true } }))
  })

  it('keeps settings with the published version, without making a new one', async () => {
    const form = await site.createForm({ extensions: { crm: { list: 'one' } } })
    await site.payload.update({ collection: 'forms' as never, id: form.id, data: { extensions: { crm: { list: 'two' } }, _status: 'published' } as never, overrideAccess: true })
    expect((await versions(form.id)).map(({ number, extensions }) => [number, extensions])).toEqual([[1, { crm: { list: 'two' } }]])
    await site.payload.update({ collection: 'forms' as never, id: form.id, draft: true, data: { extensions: { crm: { list: 'three' } }, _status: 'draft' } as never, overrideAccess: true })
    expect((await versions(form.id))[0].extensions).toEqual({ crm: { list: 'two' } })
  })

  it('stops a form from being published, but not from being saved', async () => {
    await expect(site.createForm({ extensions: { crm: { list: 'broken' } } })).rejects.toMatchObject({ data: { errors: [{ path: 'extensions', message: 'Choose another list.' }] } })
    await expect(site.createForm({ extensions: { words: 'odd' } })).rejects.toMatchObject({ data: { errors: [{ message: 'The extension "words" can’t do its part: this site no longer offers this action.' }] } })
    await expect(site.createForm({ extensions: { words: 'fail' } })).rejects.toMatchObject({ data: { errors: [{ message: expect.stringContaining('Oh no') }] } })
    await expect(site.createForm({ extensions: ['x'] })).rejects.toMatchObject({ data: { errors: [{ path: 'extensions' }] } })
    await expect(site.payload.create({ collection: 'forms' as never, draft: true, data: { title: 'Draft', definition, extensions: { crm: { list: 'broken' } }, _status: 'draft' } as never, overrideAccess: true })).resolves.toBeTruthy()
  })

  it('leaves forms alone that still have settings of an extension that is gone', async () => {
    await expect(site.createForm({ definition: asking({ gone: { any: 'thing' } }), extensions: { gone: true } })).resolves.toBeTruthy()
    await expect(site.createForm({ definition: asking({ 'Not a name': 1 }) })).rejects.toThrow()
    await expect(site.createForm({ definition: asking({ gone: 'x'.repeat(20_000) }) })).rejects.toThrow()
  })

  it('closes a form when a question type is gone, instead of breaking it', async () => {
    const form = await site.createForm()
    const [version] = await versions(form.id)
    const gone: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'g', type: 'gone', label: 'Gone' }] }] }
    await site.payload.update({ collection: 'form-versions' as never, id: version.id, data: { definition: gone } as never, overrideAccess: true })
    expect((await site.request('GET', `/forms/${form.id}/live`)).status).toBe(410)
    expect((await site.submit(form.id, { answers: { g: 'x' } })).status).toBe(410)
    // The version before a fix can't be answered either.
    await site.payload.update({ collection: 'forms' as never, id: form.id, data: { definition: relabeled('Again'), _status: 'published' } as never, overrideAccess: true })
    expect(await site.submit(form.id, { version: 1, answers: { g: 'x' } })).toMatchObject({ status: 409, body: { error: 'formChanged' } })
  })

  it('adds its question types', async () => {
    const form = await site.createForm({ definition: { pages: [{ id: 'p', questions: [{ id: 'w', type: 'word', label: 'One word' }] }] } })
    expect((await site.submit(form.id, { answers: { w: 'two words' } })).body.answers).toEqual({ w: { code: 'oneWord' } })
    expect((await site.submit(form.id, { answers: { w: 'word' } })).body).toEqual({ ok: true })
  })

  it('does its own part after every response (the example in dev/)', async () => {
    const withPerson = asking({ people: 'email' })
    withPerson.pages[0]!.questions.push({ id: 'who', type: 'shortText', label: 'Name', extensions: { people: 'name' } })
    await expect(site.createForm({ extensions: { people: { save: true } } })).rejects.toThrow()
    const form = await site.createForm({ definition: withPerson, extensions: { people: { save: true } } })
    await site.submit(form.id, { answers: { email: 'Ada@example.com', who: 'Ada' } })
    await site.submit(form.id, { answers: { email: 'jané@example.com' } })
    await site.submit(form.id, { answers: { email: 'ada@example.com', who: 'Someone else' } })
    const { docs } = await site.payload.find({ collection: 'people' as never, overrideAccess: true })
    expect(docs).toMatchObject([{ email: 'jané@example.com' }, { email: 'ada@example.com', name: 'Ada' }])
    expect((await site.request('GET', '/people', undefined, { as: site.tokens.customer })).status).toBe(403)
    expect((await site.request('GET', '/people', undefined, { as: site.tokens.editor })).body.totalDocs).toBe(2)
    expect(await inbox(form.id)).toMatchObject([{ status: 'sent', record: { collection: 'people' } }, { status: 'sent' }, { status: 'sent' }])
    const quiet = await site.createForm({ definition: withPerson })
    await site.submit(quiet.id, { answers: { email: 'b@example.com' } })
    expect(await inbox(quiet.id)).toEqual([])
  })
})
