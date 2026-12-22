// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeopleAdmin } from '../../dev/extensions/people/admin.js'
import type { FormDefinition, QuestionType } from '../../src/core/index.js'
import { createAdminExtension, type AdminExtension } from '../../src/extend/index.js'
import { PayloadForm, type VisitorExtension } from '../../src/react/index.js'

let doc: any
let sent: [string, string, any][]
const push = vi.fn()
const settings = { slugs: { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks' }, actions: [{ name: 'save-person', label: 'Add to people', hidden: true }], encrypted: false, uploads: false, extensions: ['people'] }
vi.mock('@payloadcms/ui', () => ({
  DefaultEditView: () => null, SetStepNav: () => null, useAuth: () => ({ user: { email: 'me@example.com' } }), useDocumentDrawerContext: () => undefined, useListDrawer: () => [() => null, () => null, {}],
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
  user = userEvent.setup()
  push.mockReset()
  sent = []
  settings.extensions = ['people']
  doc = { id: 7, title: 'Sign up', definition, updatedAt: '2026-12-01T10:00:00Z', _status: 'draft' }
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    sent.push([method, url.pathname, body ? JSON.parse(body as string) : url.searchParams])
    const reply = (data: unknown) => new Response(JSON.stringify(data))
    if (url.pathname === '/api/people') return reply({ docs: [{ id: 3, name: 'Ada', email: 'ada@example.com' }] })
    if (url.pathname === '/api/form-versions') return reply({ docs: [{ id: 1, number: 1, definition: { pages: [{ id: 'p', questions: [{ ...definition.pages[0]!.questions[0], extensions: { people: 'email' } }, { id: 'w', type: 'word', label: 'Word' }] }] } }] })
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
    await waitFor(() => expect(saves().at(-1)?.extensions).toEqual({ people: { save: true } }), { timeout: 3000 })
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
    const template = { id: 'one-word', name: 'One word', description: 'Asks for a word', category: 'Words', definition: { pages: [{ id: 'p', questions: [{ id: 'w', type: 'word', label: 'Word' }] }] }, followUps: [{ id: 'f', type: 'action', action: 'count' }] } as const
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
    settings.extensions = ['people', 'other']
    render(<PeopleAdmin><FormBuilder /></PeopleAdmin>)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('didn’t load: other.'))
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
  const form = { id: 1, version: 1, definition: { pages: [{ id: 'p', questions: [{ id: 'w', type: 'word', label: 'Word' }] }] } }
  const show = (props: object, wrap: (form: ReactNode) => ReactNode = (form) => form) => render(wrap(<PayloadForm form={form} send={async () => ({ ok: true })} {...props} />))
  it('says so when the page forgot an extension, and leaves the rest of the page alone', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    show({})
    expect(screen.getByRole('status')).toBeTruthy()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('missing: word'))
  })
  it('keeps the rest of the form when a control breaks', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    show({ extensions: [{ ...visitor, components: { word: () => { throw new Error('Oh no') } } }] })
    expect(screen.getByText('This question can’t be shown right now.')).toBeTruthy()
    expect(button('Send')).toBeTruthy()
  })
  it('brings types, controls and words, and the site’s own win', async () => {
    show({ extensions: [visitor] })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Just one word, please.')).toBeTruthy()
    cleanup()
    show({ extensions: [visitor], messages: { oneWord: 'Ein Wort.' } })
    await user.type(screen.getByRole('textbox', { name: /Word/ }), 'two words')
    await user.click(button('Send'))
    expect(await screen.findByText('Ein Wort.')).toBeTruthy()
  })
})
