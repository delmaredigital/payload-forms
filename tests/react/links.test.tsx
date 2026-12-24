// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useInsertionEffect } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FormLoader, FormsProvider, PayloadForm, type SendBody, type SendResult } from '../../src/react/index.js'
import type { FormDefinition } from '../../src/core/index.js'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'course', type: 'radio', label: 'Course', link: 'course', hidden: true, settings: { choices: [{ id: 'bread', label: 'Bread', places: { max: 5 } }, { id: 'cake', label: 'Cake' }] } },
  { id: 'name', type: 'shortText', label: 'Name', link: 'name' },
  { id: 'flour', type: 'shortText', label: 'Flour', showWhen: { match: 'all', conditions: [{ question: 'course', operator: 'is', value: 'bread' }] } },
] }] }
const form = { id: 7, version: 1, definition }
const box = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement
let user = userEvent.setup()
const visit = (search: string) => history.replaceState(null, '', `/${search}`)
beforeEach(() => { user = userEvent.setup(); sessionStorage.clear(); Element.prototype.scrollIntoView = () => {} })
afterEach(() => { cleanup(); visit(''); vi.unstubAllGlobals() })
const sent = () => vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))

it('fills in what the link says and sends hidden answers along', async () => {
  visit('?course=bread&name=Ana&other=1')
  const send = sent()
  render(<PayloadForm form={form} send={send} />)
  expect(box('Name').value).toBe('Ana')
  expect(screen.queryByText('Course')).toBeNull()
  await user.type(box('Flour'), 'Rye')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('status')
  expect(send.mock.lastCall![0].answers).toEqual({ course: 'bread', name: 'Ana', flour: 'Rye' })
})

it('keeps what a visitor changed after a reload, and follows a new link', async () => {
  visit('?course=bread&name=Ana')
  render(<PayloadForm form={form} />)
  await user.clear(box('Name'))
  await user.type(box('Name'), 'Bo')
  cleanup()
  render(<PayloadForm form={form} />)
  expect(box('Name').value).toBe('Bo')
  cleanup()
  // Another course: its link decides, what was typed stays.
  visit('?course=cake')
  render(<PayloadForm form={form} />)
  expect(box('Name').value).toBe('Bo')
  expect(screen.queryByRole('textbox', { name: 'Flour' })).toBeNull()
  cleanup()
  visit('?name=Cy')
  render(<PayloadForm form={form} />)
  expect(box('Name').value).toBe('Cy')
})

it('keeps an emptied answer empty after a reload', async () => {
  visit('?name=Ana')
  render(<PayloadForm form={form} />)
  await user.clear(box('Name'))
  cleanup()
  render(<PayloadForm form={form} />)
  expect(box('Name').value).toBe('')
})

it('takes answers from the page, on the server too, and before the link', async () => {
  visit('?course=cake&name=Ana')
  expect(renderToString(<PayloadForm form={form} fill={{ course: 'bread' }} />)).toContain('Flour')
  const { rerender } = render(<FormsProvider forms={{ 7: form }}><FormLoader id={7} fill={{ course: 'bread' }} /></FormsProvider>)
  expect(box('Flour')).toBeTruthy()
  expect(box('Name').value).toBe('Ana')
  rerender(<FormsProvider forms={{ 7: form }}><FormLoader id={7} fill={{ course: 'cake' }} /></FormsProvider>)
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Flour' })).toBeNull())
  rerender(<FormsProvider forms={{ 7: form }}><FormLoader id={7} /></FormsProvider>)
  expect(box('Name').value).toBe('Ana')
})

it('says it’s full when the course in the link is, and offers the waiting list if there is one', async () => {
  visit('?course=bread')
  const full = { ...form, places: { full: ['course:bread'] } }
  render(<PayloadForm form={full} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByRole('status').textContent).toMatch(/full/i)
  cleanup()
  render(<PayloadForm form={{ ...full, definition: { ...definition, places: { waitingList: true } } }} />)
  expect(box('Name')).toBeTruthy()
  cleanup()
  visit('?course=cake')
  render(<PayloadForm form={full} />)
  expect(box('Name')).toBeTruthy()
  cleanup()
  // The last place went while someone was filling it in.
  visit('?course=bread')
  render(<PayloadForm form={form} isTest send={async () => ({ ok: false, error: 'invalidAnswers', answers: { course: { code: 'choiceFull' } } })} fill={{ course: 'bread' }} />)
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
})

it('follows a new link while the page stays open, and keeps the answer when the address is tidied up', async () => {
  visit('?course=bread')
  const send = sent()
  const { rerender } = render(<PayloadForm form={form} send={send} />)
  await user.type(box('Name'), 'Bo')
  // As Next.js does: another address, and the same form again.
  history.pushState(null, '', '/?course=cake')
  rerender(<PayloadForm form={form} send={send} />)
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Flour' })).toBeNull())
  expect(box('Name').value).toBe('Bo')
  history.replaceState(null, '', '/')
  rerender(<PayloadForm form={form} send={send} />)
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('status')
  expect(send.mock.lastCall![0].answers).toEqual({ course: 'cake', name: 'Bo' })
})

it('notices a new link on its own', async () => {
  const navigation = new EventTarget()
  vi.stubGlobal('navigation', navigation)
  visit('?course=cake')
  render(<PayloadForm form={form} />)
  history.pushState(null, '', '/?course=bread')
  navigation.dispatchEvent(new Event('currententrychange'))
  expect(await screen.findByRole('textbox', { name: 'Flour' })).toBeTruthy()
  history.replaceState(null, '', '/?course=cake')
  dispatchEvent(new PopStateEvent('popstate'))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Flour' })).toBeNull())
})

it('waits until React has put a page in place, because Next.js changes the address during that', async () => {
  const navigation = new EventTarget()
  vi.stubGlobal('navigation', navigation)
  const problems = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  visit('?course=cake')
  /** What the router of Next.js does. */
  const Address = ({ to }: { to: string }) => {
    useInsertionEffect(() => {
      history.pushState(null, '', to)
      navigation.dispatchEvent(new Event('currententrychange'))
    }, [to])
    return null
  }
  const { rerender } = render(<><Address to="/?course=cake" /><PayloadForm form={form} /></>)
  rerender(<><Address to="/?course=bread" /><PayloadForm form={form} /></>)
  expect(await screen.findByRole('textbox', { name: 'Flour' })).toBeTruthy()
  // And when they leave the page with the form.
  rerender(<Address to="/elsewhere" />)
  await new Promise((done) => setTimeout(done))
  expect(problems.mock.calls.map(String)).toEqual([])
  problems.mockRestore()
})
