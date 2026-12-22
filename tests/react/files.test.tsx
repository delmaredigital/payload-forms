// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PayloadForm, type SendBody, type SendResult } from '../../src/react/index.js'

const form = (maxFiles?: number) => ({ id: 7, version: 3, maxFileBytes: 100_000, definition: { pages: [{ id: 'p', questions: [
  { id: 'cv', type: 'file', label: 'Your CV', required: true, settings: { kinds: ['pdf'], ...(maxFiles && { maxFiles }) } },
] }] } }) as Parameters<typeof PayloadForm>[0]['form']
const pdf = (name: string, size = 500) => new File([new Uint8Array(size)], name, { type: 'application/pdf' })
// The question names the group, and the button inside says what to do.
const input = () => within(screen.getByRole('group', { name: /Your CV/ })).queryByLabelText(/Choose|Drop/i) as HTMLInputElement
const button = (name: string | RegExp) => screen.getByRole('button', { name })
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); sessionStorage.clear(); Element.prototype.scrollIntoView = () => {} })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('sends files right away and the form with what stands for them', async () => {
  const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
  const calls: [string, RequestInit][] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { calls.push([url, init]); return Response.json({ ok: true, file: `token-${calls.length}` }) })
  let count = 0
  render(<PayloadForm form={form(2)} send={send} getToken={(sending) => `${sending}-${++count}`} />)
  await user.upload(input(), [pdf('One.pdf'), pdf('Two.PDF')])
  await waitFor(() => expect(screen.getByRole('status', { name: '' }).textContent).toBe('One.pdf: Ready. Two.PDF: Ready'))
  expect(calls[0]![0]).toBe('/api/forms/7/files?version=3&question=cv&ending=pdf')
  expect(calls.map(([, init]) => (init.headers as Record<string, string>)['X-Form-Token'])).toEqual(['file-1', 'file-2'])
  // No room for a third one.
  expect(input()).toBeNull()
  await user.click(button(/Two\.PDF/))
  await user.click(button('Send'))
  await screen.findByText('Thank you')
  expect(send.mock.calls[0]![0].answers).toEqual({ cv: [{ id: 'token-1', name: 'One.pdf', size: 500, type: 'application/pdf' }] })
})

it('waits for a file that is still on its way, and drops one that was cut off', async () => {
  let finish = (_: { file: string }) => {}
  const send = vi.fn(async (): Promise<SendResult> => ({ ok: true }))
  const first = render(<PayloadForm form={form()} send={send} upload={() => new Promise((done) => { finish = done })} />)
  await user.upload(input(), pdf('Slow.pdf'))
  await user.click(button('Send'))
  expect(send).not.toHaveBeenCalled()
  finish({ file: 'late' })
  await waitFor(() => expect(screen.getByRole('status', { name: '' }).textContent).toBe('Slow.pdf: Ready'))
  await user.click(button('Send'))
  await screen.findByText('Thank you')
  first.unmount()

  // What a reload in the middle of an upload leaves behind.
  sessionStorage.clear()
  const second = render(<PayloadForm form={form()} send={send} upload={async () => ({ file: 'kept' })} />)
  await user.upload(input(), pdf('Kept.pdf'))
  await screen.findByText('Kept.pdf')
  await waitFor(() => expect(sessionStorage.getItem('payload-forms:/api/forms/7')).toContain('kept'))
  second.unmount()
  const stored = sessionStorage.getItem('payload-forms:/api/forms/7')!
  sessionStorage.setItem('payload-forms:/api/forms/7', stored.replace('"id":"kept"', '"pending":"gone"'))
  render(<PayloadForm form={form()} send={send} />)
  await waitFor(() => expect(input()).toBeTruthy())
  expect(screen.queryByText('Kept.pdf')).toBeNull()
})

it('says what is wrong with a file, before and after sending it', async () => {
  const upload = vi.fn(async () => ({ error: { code: 'fileContent' } }))
  render(<PayloadForm form={form()} upload={upload} />)
  fireEvent.change(input(), { target: { files: [new File(['x'], 'virus.exe')] } })
  expect((await screen.findByRole('alert')).textContent).toMatch(/^virus\.exe: /)
  fireEvent.change(input(), { target: { files: [pdf('Big.pdf', 100_001)] } })
  expect((await screen.findByRole('alert')).textContent).toBe('Big.pdf: This file is too large. It can have up to 0.1 MB.')
  expect(upload).not.toHaveBeenCalled()
  fireEvent.change(input(), { target: { files: [pdf('Fake.pdf')] } })
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^Fake\.pdf: /))
  expect(input()).toBeTruthy()
})

it('has no accessibility problems', async () => {
  render(<PayloadForm form={form(3)} upload={async () => ({ file: 'x' })} />)
  await user.upload(input(), pdf('One.pdf'))
  await screen.findByText('One.pdf')
  const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`)).toEqual([])
})

it('takes over a newer form when a file is refused, so the visitor can go on', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(url)
    if (url.endsWith('/live')) return Response.json({ ...form(), version: 4 })
    return url.includes('version=3') ? Response.json({ ok: false, error: 'formChanged' }, { status: 409 }) : Response.json({ ok: true, file: 'new' })
  })
  const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
  render(<PayloadForm form={form()} send={send} />)
  await user.upload(input(), pdf('One.pdf'))
  await waitFor(() => expect(screen.getByRole('status', { name: '' }).textContent).toBe('One.pdf: Ready'))
  expect(calls).toHaveLength(3)
  await user.click(button('Send'))
  await screen.findByText('Thank you')
  expect(send.mock.calls[0]![0]).toMatchObject({ version: 4, answers: { cv: [{ id: 'new' }] } })
})

it('stops asking to wait once the file has arrived', async () => {
  let finish = (_: { file: string }) => {}
  render(<PayloadForm form={form()} upload={() => new Promise((done) => { finish = done })} />)
  await user.upload(input(), pdf('Slow.pdf'))
  await user.click(button('Send'))
  expect(await screen.findByText(/Wait until/)).toBeTruthy()
  finish({ file: 'late' })
  await waitFor(() => expect(screen.queryByText(/Wait until/)).toBeNull())
})
