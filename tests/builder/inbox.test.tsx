// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The inbox itself needs nothing from Payload's admin. Only the parts around it do.
vi.mock('@payloadcms/ui', () => ({}))
const { Inbox } = await import('../../src/admin/Responses.js')
const { createRequest } = await import('../../src/admin/request.js')

const question = (id: string, label: string, type = 'shortText', settings?: object) => ({ id, type, label, ...(settings && { settings }) })
const meals = (first: string) => question('meal', 'Meal', 'radio', { choices: [{ id: 'a', label: first }] })
const versions = [
  { id: 12, number: 2, definition: { pages: [{ id: 'p', questions: [question('name', 'Name'), meals('Stew')] }] } },
  { id: 11, number: 1, definition: { pages: [{ id: 'p', questions: [question('name', 'First name'), meals('Soup'), question('old', 'Old one')] }] } },
]
let docs: any[]
let deliveries: any[]
let calls: [string, string, any][]
let fail = false
let failOnly = 0
const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
let user = userEvent.setup()
beforeEach(() => {
  user = userEvent.setup()
  fail = false
  failOnly = 0
  calls = []
  docs = [{ id: 2, version: 12, status: 'new', createdAt: '2026-12-02T10:00:00Z', answers: { name: 'Ada', meal: 'a' } }, { id: 1, version: 11, status: 'done', createdAt: '2026-12-01T10:00:00Z', answers: { name: 'Grace', meal: 'a', old: 'x' }, note: 'Called' }]
  deliveries = [{ id: 5, followUp: { id: 'f', type: 'action', action: 'crm' }, status: 'failed', attempts: 6, error: 'The other side answered with status 500.' }]
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    const json = body ? JSON.parse(body as string) : undefined
    calls.push([method, url.pathname, json])
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (url.pathname.endsWith('/retry')) { deliveries[0] = { ...deliveries[0], status: 'sent' }; return reply({ ok: true }) }
    if (url.pathname === '/api/form-versions') return reply({ docs: versions })
    if (url.pathname === '/api/form-deliveries') return reply({ docs: deliveries })
    const id = Number(url.pathname.split('/')[3])
    if (method !== 'GET' && (fail || id === failOnly)) return reply({ errors: [{ message: 'Not allowed.' }] }, 403)
    if (method === 'PATCH') { docs = docs.map((doc) => (doc.id === id ? { ...doc, ...json } : doc)); return reply({}) }
    if (method === 'DELETE') { docs = docs.filter((doc) => doc.id !== id); return reply({}) }
    const [status, search] = [url.searchParams.get('where[and][1][status][equals]'), url.searchParams.get('where[and][2][search][like]')]
    const found = docs.filter((doc) => (!status || doc.status === status) && (!search || doc.answers.name.includes(search)))
    return reply({ docs: found, totalDocs: found.length, totalPages: 1 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const open = async (encrypted = false) => {
  render(<Inbox form={3} settings={{ slugs, actions: [{ name: 'crm', label: 'Send to the CRM' }], encrypted }} request={createRequest('/api')} adminPage={(path) => `/admin${path}`} />)
  await screen.findByText('2 responses')
}
const cells = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').slice(2).map((cell) => cell.textContent))

describe('the inbox', () => {
  it('lists answers with the wording each visitor saw', async () => {
    await open()
    expect(screen.getAllByRole('columnheader').slice(2).map((cell) => cell.textContent)).toEqual(['Name', 'Meal', 'Status', 'Old one (removed)'])
    expect(cells()).toEqual([['Ada', 'Stew', 'New', ''], ['Grace', 'Soup', 'Done', 'x']])
    expect(screen.getByRole('link', { name: 'Download as CSV' }).getAttribute('href')).toBe('/api/forms/3/export')
  })

  it('shows a choice from a collection as it was called when they picked it', async () => {
    const before = [...versions]
    const definition = { pages: [{ id: 'p', questions: [question('name', 'Name'), question('course', 'Course', 'radio', { choicesFrom: 'courses' })] }] }
    versions.splice(0, 2, { id: 12, number: 2, definition } as never)
    docs = [['Ada', 'Old name'], ['Grace', 'New name']].map(([name, label], index) => ({ id: index + 1, version: 12, status: 'new', createdAt: '2026-12-02T10:00:00Z', answers: { name, course: '7' }, chosen: { course: { 7: { label, document: { relationTo: 'courses', value: 7 } } } } }))
    try {
      await open()
      expect(cells().map((row) => row.slice(0, 2))).toEqual([['Ada', 'Old name'], ['Grace', 'New name']])
      await user.click(screen.getByText('Ada'))
      const detail = within(await screen.findByRole('complementary', { name: 'Response' }))
      expect(detail.getByText('Old name')).toBeTruthy()
    } finally { versions.splice(0, versions.length, ...before) }
  })

  it('filters and searches', async () => {
    await open()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(cells()).toHaveLength(1))
    expect(screen.getByRole('link', { name: 'Download done as CSV' }).getAttribute('href')).toBe('/api/forms/3/export?status=done')
    await user.type(screen.getByRole('searchbox'), 'Nobody')
    expect(await screen.findByText('Nothing matches')).toBeTruthy()
  })

  it('opens a response, tries a follow-up again and keeps a note when moving on', async () => {
    await open()
    await user.click(screen.getByText('Ada'))
    const detail = within(screen.getByRole('complementary', { name: 'Response' }))
    expect(await detail.findByText('The other side answered with status 500.')).toBeTruthy()
    await user.click(detail.getByRole('button', { name: 'Try again now' }))
    await waitFor(() => expect(detail.queryByText(/status 500/)).toBeNull())
    await user.type(detail.getByRole('textbox', { name: 'Note' }), 'Vegan')
    await user.click(detail.getByRole('button', { name: 'Older response' }))
    await waitFor(() => expect(docs[0].note).toBe('Vegan'))
    expect((screen.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement).value).toBe('Called')
    expect(calls.filter(([method]) => method === 'PATCH')).toHaveLength(1)
  })

  it('changes several at once, and puts them back when that isn’t allowed', async () => {
    await open()
    await user.click(screen.getByRole('checkbox', { name: 'Select all on this page' }))
    await user.click(screen.getByRole('button', { name: 'Mark as done' }))
    await waitFor(() => expect(docs.map(({ status }) => status)).toEqual(['done', 'done']))
    fail = true
    await user.click(screen.getByRole('checkbox', { name: 'Select all on this page' }))
    await user.click(screen.getByRole('button', { name: 'Mark as new' }))
    expect(await screen.findByText('Not allowed.')).toBeTruthy()
    expect(cells().map(([, , status]) => status)).toEqual(['Done', 'Done'])
  })

  it('shows what was saved when only some of it was', async () => {
    docs[1].status = 'new'
    failOnly = 1
    await open()
    await user.click(screen.getByRole('checkbox', { name: 'Select all on this page' }))
    await user.click(screen.getByRole('button', { name: 'Mark as done' }))
    expect(await screen.findByText('Not allowed.')).toBeTruthy()
    expect(cells().map(([, , status]) => status)).toEqual(['Done', 'New'])
  })

  it('asks before it deletes', async () => {
    await open()
    await user.click(screen.getByText('Ada'))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(docs).toHaveLength(2)
    const dialog = document.querySelector('dialog')!
    await user.click(within(dialog).getByRole('button', { name: 'Delete', hidden: true }))
    await screen.findByText('1 response')
    expect(docs.map(({ id }) => id)).toEqual([1])
  })

  it('has no search for encrypted answers, and says when a key is wrong', async () => {
    docs[0].answers = { encrypted: 'v1.xx' }
    await open(true)
    expect(screen.queryByRole('searchbox')).toBeNull()
    await user.click(screen.getAllByRole('row')[1]!.querySelector('button')!)
    expect(screen.getByText('These answers can’t be read with the current key.')).toBeTruthy()
  })

  it('has no accessibility problems', async () => {
    await open()
    await user.click(screen.getByText('Ada'))
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
    expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`)).toEqual([])
  })
})
