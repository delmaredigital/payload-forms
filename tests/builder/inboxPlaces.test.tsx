// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@payloadcms/ui', () => ({}))
const { Inbox } = await import('../../src/admin/Responses.js')
const { createRequest } = await import('../../src/admin/request.js')

const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
const definition = { places: { max: 1, waitingList: true }, pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name' }, { id: 'day', type: 'radio', label: 'Day', settings: { choices: [{ id: 'mon', label: 'Monday', places: { max: 5 } }] } }] }] }
const NOT_ALLOWED = 'It’s full. Other forms can offer these places too, so only someone who may edit what this person signed up for can give more of them.'
let bookings: Record<number, string>
let sent: any[]
let asked: URLSearchParams[]
let denied: boolean
let pools: object[]
let user = userEvent.setup()
beforeEach(() => {
  user = userEvent.setup()
  // jsdom has no dialogs of its own.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  bookings = { 1: 'confirmed', 2: 'waiting' }
  sent = []
  asked = []
  denied = false
  pools = []
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    const id = Number(url.pathname.split('/')[3])
    const count = (wanted: string) => Object.values(bookings).filter((booking) => booking === wanted).length
    if (url.pathname.endsWith('/places')) return Response.json({ waiting: count('waiting'), waitingList: true, pools: [{ pool: 'form', max: 1, taken: count('confirmed') }, { pool: 'day:mon', max: 5, taken: 1 }, ...pools] })
    if (url.pathname.endsWith('/place') && method === 'POST') {
      const wanted = JSON.parse(body as string)
      sent.push([id, wanted])
      if (denied) return Response.json({ ok: false, error: 'overNotAllowed', errors: [{ message: NOT_ALLOWED }] }, { status: 403 })
      if (wanted.booking === 'confirmed' && !wanted.over && count('confirmed') >= 1) return Response.json({ ok: false, error: 'full', errors: [{ message: 'It’s full.' }] }, { status: 409 })
      bookings[id] = wanted.booking
      return Response.json({ ok: true, booking: wanted.booking })
    }
    if (url.pathname === '/api/form-versions') return Response.json({ docs: [{ id: 9, number: 1, definition }] })
    if (url.pathname === '/api/form-deliveries') return Response.json({ docs: [] })
    asked.push(url.searchParams)
    const docs = [2, 1].map((id) => ({ id, version: 9, status: 'new', booking: bookings[id], createdAt: `2026-12-0${id}T10:00:00Z`, answers: { name: id === 1 ? 'Ada' : 'Grace' } }))
    return Response.json({ docs, totalDocs: 2, totalPages: 1 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const open = async (name: string) => {
  const { container } = render(<Inbox form={3} settings={{ slugs, actions: [], encrypted: false }} request={createRequest('/api')} adminPage={(path) => path} />)
  await screen.findByRole('list', { name: 'Places' })
  await user.click(await screen.findByRole('cell', { name }))
  return container
}
const detail = () => within(screen.getByRole('complementary', { name: 'Response' }))
const places = () => screen.getByRole('list', { name: 'Places' }).textContent

describe('places in the inbox', () => {
  it('asks before it gives someone a place that isn’t there', async () => {
    const container = await open('Grace')
    expect(places()).toBe('Places 1 of 1 (full)Monday 1 of 5Waiting 1')
    expect(detail().getByText('Waiting')).toBeTruthy()
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
    await user.click(detail().getByRole('button', { name: 'Give a place' }))
    await user.click(await screen.findByRole('button', { name: 'Give a place anyway' }))
    expect(await detail().findByText('Has a place')).toBeTruthy()
    expect(sent).toEqual([[2, { booking: 'confirmed', over: false }], [2, { booking: 'confirmed', over: true }]])
    await vi.waitFor(() => expect(places()).toContain('2 of 1 (1 too many)'))
  })

  it('says next to the button why someone may not go over the limit, instead of asking', async () => {
    denied = true
    await open('Grace')
    await user.click(detail().getByRole('button', { name: 'Give a place' }))
    expect((await detail().findByRole('alert')).textContent).toBe(NOT_ALLOWED)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sent).toEqual([[2, { booking: 'confirmed', over: false }]])
    // It goes away with the next thing that works.
    denied = false
    await user.click(detail().getByRole('button', { name: 'Take off the list' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Take off the list' }))
    await vi.waitFor(() => expect(detail().queryByRole('alert')).toBeNull())
  })

  it('names courses that aren’t in the form itself, and says when free places are for those who wait', async () => {
    pools = [{ pool: 'course:7', label: { en: 'Pottery', de: 'Töpfern' }, max: 5, taken: 4, kept: true }]
    await open('Ada')
    expect(places()).toContain('Pottery 4 of 5 (kept for people who wait)')
  })

  it('cancels a place only after asking', async () => {
    await open('Ada')
    await user.click(detail().getByRole('button', { name: 'Cancel the place' }))
    expect(sent).toEqual([])
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel the place' }))
    expect(await detail().findByText('Canceled')).toBeTruthy()
    expect(sent).toEqual([[1, { booking: 'canceled', over: false }]])
  })

  it('shows who waits, longest first', async () => {
    await open('Ada')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Place' }), 'Waiting')
    await vi.waitFor(() => expect([asked.at(-1)!.get('where[and][3][booking][equals]'), asked.at(-1)!.get('sort')]).toEqual(['waiting', 'createdAt']))
    expect(screen.getByRole('link', { name: /Download/ }).getAttribute('href')).toContain('booking=waiting')
  })
})
