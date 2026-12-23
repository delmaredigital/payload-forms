// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadForm, type FormToShow } from '../../src/react/index.js'
import type { FormDefinition } from '../../src/core/index.js'

const text = (id: string) => ({ id, type: 'shortText', label: id })
const definition: FormDefinition = { welcome: { title: 'Hello' }, pages: [
  { id: 'one', questions: [text('name'), { id: 'more', type: 'checkbox', label: 'more' }] },
  { id: 'two', showWhen: { match: 'all', conditions: [{ question: 'more', operator: 'isChecked' }] }, questions: [text('what')] },
  { id: 'three', questions: [text('end')] },
] }
const form: FormToShow = { id: 7, version: 3, definition, insights: true }
let told: object[]
let answer: () => Promise<Response>
const press = (name: string) => user.click(screen.getByRole('button', { name }))
let user = userEvent.setup()
beforeEach(() => {
  user = userEvent.setup()
  sessionStorage.clear()
  Element.prototype.scrollIntoView = () => {}
  told = []
  answer = async () => Response.json({ ok: true })
  vi.stubGlobal('fetch', vi.fn((url: string, { body }: RequestInit) => {
    if (!url.endsWith('/progress')) return Promise.resolve(Response.json({ ok: true }))
    expect(url).toBe('/api/forms/7/progress')
    told.push(JSON.parse(body as string))
    return answer()
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('what a form tells about a visit', () => {
  it('is each thing once, with the page they came from', async () => {
    render(<StrictMode><PayloadForm form={form} /></StrictMode>)
    expect(told).toEqual([{ version: 3, opened: true, page: 'welcome' }])
    await press('Start')
    await user.type(screen.getByRole('textbox'), 'Ada')
    await press('Continue')
    await press('Back')
    await press('Back')
    await press('Start')
    await press('Continue')
    await user.type(screen.getByRole('textbox'), 'x')
    await press('Send')
    await screen.findByText('Thank you')
    expect(told).toEqual([
      { version: 3, opened: true, page: 'welcome' }, { version: 3, page: 'one', from: 'welcome' }, { version: 3, started: true }, { version: 3, page: 'three', from: 'one' },
    ])
    // Nothing of what was typed, and nothing about who it is.
    expect(JSON.stringify(told)).not.toContain('Ada')
  })

  it('counts someone who leaves everything empty as started', async () => {
    render(<PayloadForm form={{ ...form, definition: { pages: definition.pages.slice(2) } }} />)
    await press('Send')
    expect(told).toEqual([{ version: 3, opened: true, page: 'three' }, { version: 3, started: true }])
  })

  it.each([['the server can’t be reached', async () => { throw new TypeError('Failed to fetch') }], ['there is no such route', async () => new Response('Not found', { status: 404 })], ['no answer ever comes', () => new Promise<Response>(() => {})], ['something blocks it at once', () => { throw new Error('Blocked') }]])('never gets in the way when %s', async (_, reply) => {
    answer = reply
    const problem = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<PayloadForm form={{ ...form, definition: { pages: definition.pages.slice(2) } }} />)
    await user.type(screen.getByRole('textbox'), 'Ada')
    await press('Send')
    await screen.findByText('Thank you')
    expect(problem).not.toHaveBeenCalled()
    problem.mockRestore()
  })

  it('is nothing when the site doesn’t count, in the builder’s test, or when something else sends the form', async () => {
    const send = async () => ({ ok: true as const })
    for (const props of [{ form: { ...form, insights: undefined } }, { form, isTest: true }, { form, send }]) {
      render(<PayloadForm {...props} />)
      await press('Start')
      cleanup()
    }
    expect(told).toEqual([])
  })
})
