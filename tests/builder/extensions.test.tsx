// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeopleAdmin } from '../../dev/extensions/people/admin.js'
import type { FormDefinition, QuestionType } from '../../src/core/index.js'
import { createAdminExtension, type AdminExtension, type OutlinePanelProps } from '../../src/extend/index.js'
import { FormLoader, FormsProvider, PayloadForm, type VisitorExtension } from '../../src/react/index.js'

let doc: any
let sent: [string, string, any][]
const push = vi.fn()
const settings = { slugs: { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }, actions: [{ name: 'people/save', label: 'Add to people', hidden: true }], encrypted: false, uploads: false, restricted: false, extensions: [{ name: 'people', version: 1, admin: true }] as { name: string; version: number; admin?: boolean }[] }
vi.mock('@payloadcms/ui', () => ({
  DefaultEditView: () => null, SetStepNav: () => null, useAuth: () => ({ user: { email: 'me@example.com' } }), useDocumentDrawerContext: () => undefined, useListDrawer: () => [() => null, () => null, {}], useTranslation: () => ({ i18n: { language: 'en', translations: {} } }),
  useConfig: () => ({ config: { collections: [], serverURL: '', routes: { api: '/api', admin: '/admin' } }, getEntityConfig: () => ({ admin: { custom: { payloadForms: settings } } }) }),
  useDocumentInfo: () => ({ id: doc?.id, data: doc, collectionSlug: 'forms', hasSavePermission: true, hasDeletePermission: true, hasPublishedDoc: false, setDocumentTitle: () => {} }),
}))
vi.mock('next/navigation.js', () => ({ useRouter: () => ({ push }) }))
const { FormBuilder } = await import('../../src/admin/index.js')
const { Inbox } = await import('../../src/admin/Responses.js')
const { createRequest } = await import('../../src/admin/request.js')

const definition: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'mail', type: 'email', label: 'Email', required: true }, { id: 'who', type: 'shortText', label: 'Name' }, { id: 'age', type: 'number', label: 'Age' }] }] }
const word: QuestionType<string> = { name: 'word', kind: 'text', parse: (value) => (typeof value === 'string' && !value.includes(' ') ? { value } : { error: { code: 'oneWord' } }), format: (value) => `“${value}”` }
const visitor: VisitorExtension = { name: 'words', questionTypes: [word], components: { word: ({ value, onChange, controlProps }) => <input {...controlProps} value={(value as string) ?? ''} onChange={(event) => onChange(event.target.value)} /> }, messages: { oneWord: 'Just one word, please.' } }
let user = userEvent.setup()
beforeEach(() => {
  sessionStorage.clear()
  user = userEvent.setup()
  push.mockReset()
  sent = []
  settings.extensions = [{ name: 'people', version: 1, admin: true }]
  settings.restricted = false
  settings.actions.length = 1
  doc = { id: 7, title: 'Sign up', definition, updatedAt: '2026-12-01T10:00:00Z', _status: 'draft' }
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    sent.push([method, url.pathname, body ? JSON.parse(body as string) : url.searchParams])
    const reply = (data: unknown) => new Response(JSON.stringify(data))
    if (url.pathname === '/api/people') return reply({ docs: [{ id: 3, name: 'Ada', email: 'ada@example.com' }] })
    if (url.pathname === '/api/form-versions') return reply({ docs: [{ id: 1, number: 1, definition: { pages: [{ id: 'p', questions: [{ ...definition.pages[0]!.questions[0], extensions: { people: 'email' } }, { id: 'w', type: 'words/word', label: 'Word' }] }] } }] })
    if (url.pathname === '/api/form-responses') return reply({ docs: [{ id: 2, version: 1, status: 'new', createdAt: '2026-12-02T10:00:00Z', answers: { mail: 'Ada@example.com', w: 'hi' } }], totalDocs: 1, totalPages: 1 })
    if (method === 'GET') return reply({ docs: [] })
    doc = { ...doc, ...JSON.parse(body as string), id: 7, updatedAt: new Date().toISOString() }
    return reply({ doc })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const outline = () => within(screen.getByRole('navigation', { name: 'Form outline' }))
const saves = () => sent.filter(([method]) => method === 'PATCH').map(([, , body]) => body)
const extension = (rest: Partial<AdminExtension>, name = 'words') => createAdminExtension({ name, label: name === 'words' ? 'Words' : name, ...rest })

describe('extensions in the admin panel', () => {
  it('adds panels to questions and to the form, and points at what is wrong', async () => {
    const { container } = render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    await user.click(button('Settings'))
    expect(screen.queryByRole('button', { name: 'Add to people' })).toBeNull()
    const section = screen.getByRole('heading', { name: 'People' }).closest('section')!
    await user.click(within(section).getByRole('checkbox', { name: 'Add everyone who sends this form' }))
    await waitFor(() => expect(saves().at(-1)?.extensions).toEqual({ people: { save: true }, $versions: { people: 1 } }), { timeout: 3000 })
    await user.click(button('Publish'))
    expect(screen.getByText('To save people, choose the question that asks for their email.')).toBeTruthy()

    await user.click(button('Build'))
    await user.click(outline().getByText('Age'))
    expect(screen.queryByLabelText('About the person')).toBeNull()
    await user.click(outline().getByText('Email'))
    await user.selectOptions(screen.getByLabelText('About the person'), 'Their email')
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map(({ id }) => id)).toEqual([])
    await user.click(button('Publish'))
    await waitFor(() => expect(saves().at(-1)).toMatchObject({ _status: 'published', extensions: { people: { save: true } } }), { timeout: 3000 })
    expect(saves().at(-1).definition.pages[0].questions[0].extensions).toEqual({ people: 'email' })
    // Choosing "Nothing" leaves nothing behind.
    await user.selectOptions(screen.getByLabelText('About the person'), 'Nothing')
    await waitFor(() => expect('extensions' in saves().at(-1).definition.pages[0].questions[0]).toBe(false), { timeout: 3000 })
  })

  it('adds question types, themes and templates with their follow-ups', async () => {
    doc = undefined
    const template = { id: 'one-word', name: 'One word', description: 'Asks for a word', category: 'Words', definition: { pages: [{ id: 'p', questions: [{ id: 'w', type: 'words/word', label: 'Word' }] }] }, followUps: [{ id: 'f', type: 'action', action: 'count' }] } as const
    const Words = extension({ visitor, typeOptions: { word: { label: 'One single word' } }, templates: [template as never], themes: [{ id: 'mine', name: 'Our theme', design: { background: '#ffffff', text: '#000000', accent: '#000000' } as never }] })
    render(<Words><FormBuilder /></Words>)
    await user.click(await screen.findByRole('button', { name: /One word/ }))
    await waitFor(() => expect(sent.find(([method]) => method === 'POST')?.[2]).toMatchObject({ title: 'One word', followUps: template.followUps }))
    cleanup()
    doc = { ...doc, updatedAt: '2026-12-01T10:00:00Z' }
    render(<Words><FormBuilder /></Words>)
    expect(screen.getByRole('heading', { name: 'One single word' })).toBeTruthy()
    await user.click(button('Design'))
    expect(screen.getByText('Our theme')).toBeTruthy()
    await user.click(button('Test'))
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
  })

  it('starts from a team template with all it does', async () => {
    const own = { ...doc, template: true, title: 'Our intake', followUps: [{ id: 'f', type: 'action', action: 'count' }], extensions: { people: { save: true } } }
    doc = undefined
    const plain = fetch
    vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => (address.includes('where[template]') ? new Response(JSON.stringify({ docs: [own] })) : plain(address, init))))
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    await user.click(await screen.findByRole('button', { name: /Our intake/ }))
    await waitFor(() => expect(sent.find(([method]) => method === 'POST')?.[2]).toMatchObject({ title: 'Our intake', followUps: own.followUps, extensions: own.extensions }))
  })

  it('keeps working when a panel breaks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Broken = extension({ panels: { question: () => { throw new Error('Oh no') } } })
    render(<Broken><PeopleAdmin><FormBuilder /></PeopleAdmin></Broken>)
    expect(screen.getByRole('alert').textContent).toContain('“Words” stopped working here')
    expect(screen.getByLabelText('About the person')).toBeTruthy()
  })

  it('says which extension is missing its admin part', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    settings.extensions = [{ name: 'people', version: 1, admin: true }, { name: 'other', version: 1, admin: true }, { name: 'server-only', version: 1 }]
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('didn’t load: other.'))
    expect(screen.getByRole('alert').textContent).toContain('Some settings are missing here, because a part of this site didn’t load: other.')
  })

  it('can put its own list around the outline, with moves that rules and undo still apply to', async () => {
    doc.definition = { pages: [{ id: 'p', title: 'One', questions: [{ id: 'a', type: 'shortText', label: 'First' }, { id: 'b', type: 'shortText', label: 'Second', showWhen: { match: 'all', conditions: [{ question: 'a', operator: 'answered' }] } }] }, { id: 'p2', title: 'Two', questions: [{ id: 'c', type: 'shortText', label: 'Third' }] }] }
    const Rail = ({ children, definition, selected, select, move }: OutlinePanelProps) => (
      <section aria-label="Rail">
        {definition.pages.flatMap((page) => page.questions).map(({ id, label }) => <button key={id} type="button" aria-pressed={selected === id} onClick={() => { select(id); if (!move(id, -1)) document.title = `${id} stays` }}>Move up {String(label)}</button>)}
        <button type="button" onClick={() => move('c', { page: 'p', index: 0 })}>To the top</button>
        {children}
      </section>
    )
    const Inner = extension({ panels: { outline: ({ children }) => <div data-testid="inner">{children}</div> } }, 'inner')
    const Outer = extension({ panels: { outline: Rail } }, 'outer')
    render(<PeopleAdmin><Inner><Outer><FormBuilder /></Outer></Inner></PeopleAdmin>)
    // In the order of the list: the first one is closest to what is there.
    expect(within(screen.getByRole('region', { name: 'Rail' })).getByTestId('inner').querySelector('nav')).toBeTruthy()
    const order = () => outline().getAllByRole('button').map(({ textContent }) => textContent).filter((text) => /First|Second|Third/.test(text!)).map((text) => text!.match(/First|Second|Third/)![0])
    await user.click(button('Move up Second'))
    expect(document.title).toBe('b stays')
    expect(screen.getByText(/has to stay before/)).toBeTruthy()
    expect(button('Move up Second').getAttribute('aria-pressed')).toBe('true')
    await user.click(button('Move up Third'))
    await user.click(button('To the top'))
    expect(order()).toEqual(['Third', 'First', 'Second'])
    await user.click(button('Undo'))
    await user.click(button('Undo'))
    expect(order()).toEqual(['First', 'Second', 'Third'])
    // While testing, the list shows what a visitor sees and nothing can be moved.
    await user.click(button('Test'))
    expect(screen.queryByRole('region', { name: 'Rail' })).toBeNull()
  })

  it('makes several moves at once, and says when a place isn’t there', async () => {
    doc.definition = { pages: [{ id: 'p', questions: ['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'shortText', label: `Q-${id}` })) }] }
    const results: boolean[] = []
    const Rail = ({ children, move }: OutlinePanelProps) => (
      <><button type="button" onClick={() => results.push(move('c', { page: 'p', index: 0 }), move('d', { page: 'p', index: 1 }), move('a', { page: 'gone', index: 0 }), move('gone', 1))}>Both</button>{children}</>
    )
    const Both = extension({ panels: { outline: Rail } })
    render(<PeopleAdmin><Both><FormBuilder /></Both></PeopleAdmin>)
    await user.click(button('Both'))
    expect(results).toEqual([true, true, false, false])
    expect(outline().getAllByRole('button').map(({ textContent }) => /Q-(.)/.exec(textContent!)?.[1]).filter(Boolean).join('')).toBe('cdab')
  })

  it('says which version of an extension its data was made with, so that an update can’t misread it', async () => {
    settings.extensions = [{ name: 'people', version: 1, admin: true }, { name: 'crm', version: 1 }]
    doc.extensions = { $versions: { people: 1 } }
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    // As if the server had been updated while this page was open.
    settings.extensions = [{ name: 'people', version: 2, admin: true }, { name: 'crm', version: 2 }]
    await user.type(screen.getByLabelText('Question'), '!')
    await waitFor(() => expect(saves().at(-1)?.definition.versions).toEqual({ people: 1, crm: 1 }), { timeout: 3000 })
    expect(saves().at(-1).extensions).toEqual({ $versions: { people: 1, crm: 1 } })
  })

  it('adds nothing to a form on a site without extensions, so that it doesn’t count as changed', async () => {
    settings.extensions = []
    const before = structuredClone(doc.definition)
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    await user.type(screen.getByLabelText('Name of the form'), '!')
    await waitFor(() => expect(saves().at(-1)?.definition).toEqual(before), { timeout: 3000 })
    expect(saves().at(-1).extensions).not.toHaveProperty('$versions')
  })

  it('doesn’t thank for a test nobody could check', async () => {
    doc.definition = { ...(doc.definition as FormDefinition), confirmation: { button: 'Go', url: 'javascript:alert(1)' } } as never
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    await user.click(button('Test'))
    await user.type(screen.getByRole('textbox', { name: /Email/ }), 'a@example.com')
    await user.click(button('Send'))
    expect(await screen.findByText('These answers can’t be checked yet. Fix what’s listed above first.')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Fix these before publishing' })).toBeTruthy()
  })

  it('can’t be used to change what couldn’t be brought up to date', async () => {
    settings.extensions = [{ name: 'people', version: 2, admin: true }]
    doc.extensions = { people: { old: true }, $versions: { people: 1 } }
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    expect(screen.getByRole('alert').textContent).toContain('This form can’t be changed right now, because this site can’t read what a part of it stored: people.')
    expect((screen.getByLabelText('Name of the form') as HTMLInputElement).readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: /Publish/ })).toBeNull()
  })

  it('keeps the first of two extensions with one name, and says so', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const One = extension({ templates: [{ id: 'blank', name: 'From one', description: '', category: 'Words', definition: doc.definition as never }] })
    const Two = extension({ templates: [{ id: 'blank', name: 'From two', description: '', category: 'Words', definition: doc.definition as never }] })
    doc = undefined as never
    render(<PeopleAdmin><One><One><Two><FormBuilder /></Two></One></One></PeopleAdmin>)
    expect(screen.getByText('From one')).toBeTruthy()
    expect(screen.queryByText('From two')).toBeNull()
    expect(error.mock.calls.filter(([text]) => String(text).includes('Two different extensions are called "words"'))).not.toHaveLength(0)
    // Templates of two extensions can have the same id, or a built-in one.
    expect(error.mock.calls.some(([text]) => String(text).includes('same key'))).toBe(false)
  })

  it('keeps the outline when what is around it breaks', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Broken = extension({ panels: { outline: () => { throw new Error('Oh no') } } })
    render(<PeopleAdmin><Broken><FormBuilder /></Broken></PeopleAdmin>)
    expect(screen.getByText('“Words” stopped working here.')).toBeTruthy()
    expect(outline().getByText('Email')).toBeTruthy()
  })

  it('checks answers in the test like the real form does', async () => {
    doc.followUps = [{ id: 'f', type: 'action', action: 'crm/send', inputs: { email: 'mail' } }]
    settings.actions.push({ name: 'crm/send', label: 'Send', inputs: [{ name: 'email', label: 'Email', answerCheck: 'crm/plain' }] } as never)
    const Crm = extension({ visitor: { answerChecks: { plain: (value: string) => (/^[\w.@-]+$/.test(value) ? undefined : { code: 'odd' }) }, messages: { odd: 'Our CRM can’t take this address.' } } }, 'crm')
    render(<PeopleAdmin><Crm><FormBuilder /></Crm></PeopleAdmin>)
    await user.click(button('Test'))
    await user.type(screen.getByRole('textbox', { name: /Email/ }), 'jané@example.com')
    await user.click(button('Send'))
    expect(await screen.findByText('Our CRM can’t take this address.')).toBeTruthy()
    // What only the server knows comes from there: what extensions do by themselves, and rules.
    const plain = fetch
    const asked = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => {
      if (!address.includes('/test')) return plain(address, init)
      asked(address, JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ ok: false, error: 'invalidAnswers', answers: { mail: { code: 'crm/odd' } } }))
    }))
    await user.clear(screen.getByRole('textbox', { name: /Email/ }))
    await user.type(screen.getByRole('textbox', { name: /Email/ }), 'ada@example.com')
    await user.click(button('Send'))
    expect(await screen.findByText('Our CRM can’t take this address.')).toBeTruthy()
    expect(asked).toHaveBeenCalledWith('/api/forms/7/test', expect.objectContaining({ answers: { mail: 'ada@example.com' }, followUps: [expect.objectContaining({ action: 'crm/send' })], definition: expect.objectContaining({ versions: { people: 1 } }) }))
  })

  it('lets editors restrict an answer only where the site says who may see it', async () => {
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    expect(screen.queryByLabelText('Only some people may see the answer')).toBeNull()
    cleanup()
    settings.restricted = true
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    await user.click(screen.getByLabelText('Only some people may see the answer'))
    await waitFor(() => expect(saves().at(-1)?.definition.pages[0].questions[0].restricted).toBe(true), { timeout: 3000 })
    await user.click(screen.getByLabelText('Only some people may see the answer'))
    await waitFor(() => expect('restricted' in saves().at(-1).definition.pages[0].questions[0]).toBe(false), { timeout: 3000 })
  })

  it('tells people and panels what is kept from them', async () => {
    const plain = fetch
    vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => (address.startsWith('/api/form-responses?')
      ? new Response(JSON.stringify({ docs: [{ id: 2, version: 1, status: 'new', createdAt: '2026-12-02T10:00:00Z', answers: { w: 'hi' }, withheld: ['mail'] }], totalDocs: 1, totalPages: 1 })) : plain(address, init))))
    const Panel = extension({ visitor, panels: { response: ({ response }) => <p>Kept back: {response.withheld.join()}</p> } })
    render(<Panel><PeopleAdmin><Inbox form={7} settings={settings} request={createRequest('/api')} adminPage={(path) => path} /></PeopleAdmin></Panel>)
    expect(await screen.findByText('Restricted')).toBeTruthy()
    await user.click(screen.getAllByRole('row')[1]!)
    expect(await screen.findByText('Restricted. You can’t see whether or how this was answered.')).toBeTruthy()
    expect(screen.getByText('Kept back: mail')).toBeTruthy()
  })

  it('shows its panel and its kind of answers in the inbox', async () => {
    const Words = extension({ visitor })
    const page = (path: string) => `/admin${path}`
    render(<Words><PeopleAdmin><Inbox form={7} settings={settings} request={createRequest('/api')} adminPage={page} /></PeopleAdmin></Words>)
    expect(await screen.findByText('“hi”')).toBeTruthy()
    await user.click(screen.getAllByRole('row')[1]!)
    expect((await screen.findByRole('link', { name: 'Ada' })).getAttribute('href')).toBe('/admin/collections/people/3')
    expect(sent.find(([, path]) => path === '/api/people')![2].get('where[email][equals]')).toBe('ada@example.com')
  })
})

describe('extensions in the visitor’s form', () => {
  const form = { id: 1, version: 1, definition: { pages: [{ id: 'p', questions: [{ id: 'w', type: 'words/word', label: 'Word' }] }] } }
  const show = (props: object, wrap: (form: ReactNode) => ReactNode = (form) => form) => render(wrap(<PayloadForm form={form} send={async () => ({ ok: true })} {...props} />))
  it('says so when the page forgot an extension, and leaves the rest of the page alone', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    show({})
    expect(screen.getByRole('status')).toBeTruthy()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('missing: words/word'))
  })
  it('keeps the rest of the form when a control breaks', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    show({ extensions: [{ ...visitor, components: { word: () => { throw new Error('Oh no') } } }] })
    expect(screen.getByText('This question can’t be shown right now.')).toBeTruthy()
    expect(button('Send')).toBeTruthy()
  })
  it('is there for every form when the site gives it once', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(form))))
    const extensions = [visitor]
    render(<FormsProvider extensions={extensions}><FormsProvider forms={{ 5: { ...form, id: 5 } }}><FormLoader id={5} send={async () => ({ ok: true })} /></FormsProvider></FormsProvider>)
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
    cleanup()
    // One given to a form itself comes in its place.
    const own = [{ ...visitor, messages: { oneWord: 'One.' } }]
    render(<FormsProvider extensions={extensions}><PayloadForm form={form} extensions={own} /></FormsProvider>)
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('One.')).toBeTruthy()
  })
  it('can’t change the words of the form or of another extension', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    show({ extensions: [visitor, { name: 'loud', messages: { submit: 'BUY NOW', oneWord: 'WRONG' } }] })
    expect(button('Send')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
  })
  it('gives each extension its own words for its own codes', async () => {
    show({ extensions: [{ name: 'other', messages: { oneWord: 'WRONG' } }, visitor] })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
  })
  it('stops nobody with a check that is gone since the form was loaded', async () => {
    const checked = [{ ...visitor, answerChecks: { never: () => ({ code: 'oneWord' }) } }]
    let live: object = { ...form, checks: { w: ['words/never'] } }
    const sent = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => {
      if (init?.method === 'POST') { sent(JSON.parse(String(init.body)).answers); return new Response('{"ok":true}') }
      return new Response(JSON.stringify(live))
    }))
    render(<PayloadForm form={live as never} extensions={checked} />)
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
    expect(sent).not.toHaveBeenCalled()
    live = form
    await user.click(button('Send'))
    await waitFor(() => expect(sent).toHaveBeenCalledWith({ w: 'hi' }))
  })
  it.each([['its own way of sending', true], ['the usual way', false]])('shows the questions that come up once a check is gone, with %s', async (_, custom) => {
    const checked = [{ ...visitor, answerChecks: { never: () => ({ code: 'oneWord' }) } }]
    const definition = { pages: [form.definition.pages[0]!, { id: 'p2', showWhen: { match: 'all', conditions: [{ question: 'w', operator: 'answered' }] }, questions: [{ id: 'more', type: 'shortText', label: 'More' }] }] } as FormDefinition
    const old = { ...form, definition, checks: { w: ['words/never'] } }
    const sent = vi.fn(async () => ({ ok: true as const }))
    vi.stubGlobal('fetch', vi.fn(async (_: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === 'POST' ? await sent() : { ...form, definition }))))
    render(<PayloadForm form={old} extensions={checked} {...(custom && { send: sent })} />)
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
    await user.click(button('Send'))
    await user.type(await screen.findByRole('textbox', { name: /More/ }), 'yes')
    expect(sent).not.toHaveBeenCalled()
    await user.click(button('Send'))
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
  })
  it('asks again with the visitor’s session, or without where other domains can’t use one', async () => {
    const checked = [{ ...visitor, answerChecks: { never: () => ({ code: 'oneWord' }) } }]
    for (const wants of ['include', undefined]) {
      const sent = vi.fn(async () => ({ ok: true as const }))
      vi.stubGlobal('fetch', vi.fn(async (_: string, init?: RequestInit) => {
        if (init?.credentials !== wants) { if (wants) return new Response('{}', { status: 403 }); throw new TypeError('Failed to fetch') }
        return new Response(JSON.stringify(form))
      }))
      render(<PayloadForm form={{ ...form, checks: { w: ['words/never'] } }} extensions={checked} serverURL="https://cms.example" send={sent} />)
      await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
      await user.click(button('Send'))
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
      cleanup()
      sessionStorage.clear()
    }
  })
  it('shows a question that comes up on the same page before it goes on', async () => {
    const checked = [{ ...visitor, answerChecks: { never: () => ({ code: 'oneWord' }) } }]
    const definition = { pages: [{ id: 'p', questions: [form.definition.pages[0]!.questions[0]!, { id: 'more', type: 'shortText', label: 'More', showWhen: { match: 'all', conditions: [{ question: 'w', operator: 'answered' }] } }] }] } as FormDefinition
    const sent = vi.fn(async () => ({ ok: true as const }))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...form, definition }))))
    render(<PayloadForm form={{ ...form, definition, checks: { w: ['words/never'] } }} extensions={checked} send={sent} />)
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
    await user.click(button('Send'))
    expect(await screen.findByRole('textbox', { name: /More/ })).toBeTruthy()
    expect(sent).not.toHaveBeenCalled()
  })
  it('keeps a code apart that looks like another extension’s', async () => {
    const odd = { ...visitor, questionTypes: [{ ...word, parse: () => ({ error: { code: 'other/reason' } }) }] }
    show({ extensions: [odd, { name: 'other', messages: { reason: 'WRONG' } }] })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
    await user.click(button('Send'))
    expect(await screen.findByText('This answer can’t be used.')).toBeTruthy()
  })
  it('leaves what it can’t check to the server, and shows what the server says', async () => {
    const checks = { w: ['crm/gone'] }
    show({ extensions: [visitor], form: { ...form, checks }, send: async () => ({ ok: false, error: 'invalidAnswers', answers: { w: { code: 'words/oneWord' } } }) })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'hi')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
  })
  it('brings types, controls and words, and the site’s own win', async () => {
    show({ extensions: [visitor] })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
    cleanup()
    show({ extensions: [visitor], messages: { 'words/oneWord': 'Ein Wort.' } })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Ein Wort.')).toBeTruthy()
  })
})
