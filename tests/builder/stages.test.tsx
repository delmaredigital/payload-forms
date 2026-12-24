// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Builder, type SaveResult } from '../../src/builder/Builder.js'
import type { Draft } from '../../src/builder/useDraft.js'

vi.mock('@payloadcms/ui', () => ({}))
const { Inbox } = await import('../../src/admin/Responses.js')
const { createRequest } = await import('../../src/admin/request.js')

const definition = { pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }] }] }
const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
let docs: any[]
let stages: object[]
let changes: [string, any][]
let asked: URLSearchParams
let user = userEvent.setup()
beforeEach(() => {
  user = userEvent.setup()
  Element.prototype.scrollIntoView = () => {}
  changes = []
  stages = [{ id: 'talk', name: 'Interview' }, { id: 'hired', name: 'Hired', done: true }]
  docs = [{ id: 2, version: 1, status: 'new', createdAt: '2026-12-02T10:00:00Z', answers: { name: 'Ada' } }, { id: 1, version: 1, status: 'open', stage: 'old', assignee: 99, createdAt: '2026-12-01T10:00:00Z', answers: { name: 'Grace' } }]
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    const reply = (data: unknown) => new Response(JSON.stringify(data))
    if (url.pathname === '/api/form-versions') return reply({ docs: [{ id: 1, number: 1, definition }] })
    if (url.pathname === '/api/form-deliveries') return reply({ docs: [] })
    if (url.pathname === '/api/forms/3') return reply({ id: 3, stages })
    if (url.pathname === '/api/users') return reply({ docs: [{ id: 7, email: 'ana@example.com' }, { id: 8, email: 'bo@example.com' }] })
    if (url.pathname.endsWith('/places')) return reply({ pools: [] })
    if (method === 'PATCH') { const id = Number(url.pathname.split('/')[3]); const json = JSON.parse(body as string); changes.push([String(id), json]); docs = docs.map((doc) => (doc.id === id ? { ...doc, ...json } : doc)); return reply({}) }
    asked = url.searchParams
    return reply({ docs, totalDocs: docs.length, totalPages: 1 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const violations = async (container: Element) => (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)
const open = async () => {
  const { container } = render(<Inbox form={3} settings={{ slugs, users: 'users', actions: [], encrypted: false }} request={createRequest('/api')} adminPage={(path) => `/admin${path}`} me={7} />)
  await screen.findByRole('columnheader', { name: 'Stage' })
  await screen.findByRole('combobox', { name: 'Assigned to' })
  return container
}
const cells = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(3, 5).map((cell) => cell.textContent))
const options = (name: string, within_: HTMLElement = document.body) => within(within(within_).getByRole('combobox', { name })).getAllByRole('option').map((option) => option.textContent)

it('shows and changes the stage and who does it', async () => {
  const container = await open()
  // A stage that is gone, and someone who is gone.
  expect(cells()).toEqual([['New', ''], ['In progress', 'Someone else']])
  await user.click(screen.getAllByRole('button', { name: /^Dec|^[A-Z][a-z]{2} \d/ })[0]!)
  const panel = screen.getByRole('complementary', { name: 'Response' })
  expect(within(panel).queryByRole('checkbox', { name: 'Done' })).toBeNull()
  // "Done" would say nothing next to "Hired".
  expect(options('Stage', panel)).toEqual(['New', 'Interview', 'Hired'])
  expect(options('Assigned to', panel)).toEqual(['Nobody', 'Me', 'bo@example.com'])
  await user.selectOptions(within(panel).getByRole('combobox', { name: 'Stage' }), 'Interview')
  await user.selectOptions(within(panel).getByRole('combobox', { name: 'Assigned to' }), 'Me')
  await waitFor(() => expect(cells()[0]).toEqual(['Interview', 'Me']))
  expect(changes).toEqual([['2', { stage: 'talk', status: 'open' }], ['2', { assignee: 7 }]])
  expect(await violations(container)).toEqual([])
})

it('filters, and moves several at once', async () => {
  await open()
  expect(options('Stage')).toEqual(['All stages', 'New', 'Interview', 'Hired', 'Everything finished'])
  await user.selectOptions(screen.getByRole('combobox', { name: 'Stage' }), 'Interview')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Assigned to' }), 'Me')
  await waitFor(() => expect([asked.get('where[and][1][stage][equals]'), asked.get('where[and][4][assignee][equals]')]).toEqual(['talk', '7']))
  expect(screen.getByRole('link', { name: 'Download as CSV' }).getAttribute('href')).toBe('/api/forms/3/export?stage=talk&assignee=7')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Assigned to' }), 'Assigned to nobody')
  await waitFor(() => expect(asked.get('where[and][4][assignee][exists]')).toBe('false'))
  await user.click(await screen.findByRole('checkbox', { name: 'Select all on this page' }))
  await user.selectOptions(screen.getByRole('combobox', { name: 'Move to a stage' }), 'Hired')
  await waitFor(() => expect(changes).toEqual([['2', { stage: 'hired', status: 'done' }], ['1', { stage: 'hired', status: 'done' }]]))
})

it('shows everything at once, but doesn’t wait forever for the rest', async () => {
  const answer = fetch
  const show = () => render(<Inbox form={3} settings={{ slugs, users: 'users', actions: [], encrypted: false }} request={createRequest('/api')} adminPage={(path) => path} me={7} />)
  let release = () => {}
  const late = new Promise<void>((done) => { release = done })
  vi.stubGlobal('fetch', vi.fn(async (address: string, options?: RequestInit) => { if (new URL(address, 'http://x').pathname === '/api/forms/3') await late; return answer(address, options) }))
  show()
  await new Promise((done) => setTimeout(done, 100))
  // Not first with the words of forms without stages, which would change under the pointer.
  expect(screen.queryByRole('table')).toBeNull()
  release()
  expect(await screen.findByRole('columnheader', { name: 'Stage' })).toBeTruthy()
  cleanup()
  vi.stubGlobal('fetch', vi.fn(async (address: string, options?: RequestInit) => (new URL(address, 'http://x').pathname === '/api/users' ? new Promise<Response>(() => {}) : answer(address, options))))
  show()
  expect(await screen.findByRole('table', {}, { timeout: 6000 })).toBeTruthy()
})

it('lets people who see only themselves find their own responses', async () => {
  const answer = fetch
  docs = docs.map((doc) => ({ ...doc, assignee: null }))
  vi.stubGlobal('fetch', vi.fn(async (address: string, options?: RequestInit) => (new URL(address, 'http://x').pathname === '/api/users' ? Response.json({ docs: [{ id: 7, email: 'ana@example.com' }] }) : answer(address, options))))
  render(<Inbox form={3} settings={{ slugs, users: 'users', actions: [], encrypted: false }} request={createRequest('/api')} adminPage={(path) => path} me={7} />)
  expect(await screen.findByRole('combobox', { name: 'Assigned to' })).toBeTruthy()
})

it('stays simple without stages', async () => {
  stages = []
  render(<Inbox form={3} settings={{ slugs, actions: [], encrypted: false }} request={createRequest('/api')} adminPage={(path) => path} />)
  expect(await screen.findByRole('columnheader', { name: 'Status' })).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('sets the stages up in the builder', async () => {
  const save = vi.fn<(draft: Draft) => Promise<SaveResult>>(async () => ({ ok: true }))
  const { container } = render(<Builder initial={{ title: 'Job', definition, acceptingResponses: true, closesAt: null, template: false }} published={false} changed save={save} publish={save} />)
  await user.click(screen.getByRole('button', { name: 'Settings' }))
  await user.click(screen.getByRole('button', { name: 'Add a stage' }))
  await user.keyboard('Interview')
  await user.click(screen.getByRole('button', { name: 'Add another stage' }))
  await user.keyboard('Hired')
  await user.click(within(screen.getByRole('group', { name: 'Stage 2' })).getByRole('checkbox', { name: 'Finished' }))
  await user.click(screen.getByRole('button', { name: 'Move Hired up' }))
  await waitFor(() => expect(save.mock.lastCall![0].stages).toMatchObject([{ name: 'Hired', done: true }, { name: 'Interview' }]), { timeout: 3000 })
  expect(await violations(container)).toEqual([])
})
