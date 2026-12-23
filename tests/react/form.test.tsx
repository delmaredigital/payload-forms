// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { useState } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadForm, type SendBody, type SendResult } from '../../src/react/index.js'
import type { FormDefinition, QuestionType } from '../../src/core/index.js'
import { templates } from '../../src/templates/index.js'

const definition: FormDefinition = {
  welcome: { title: 'Hello', button: 'Begin' },
  pages: [
    { id: 'p1', title: 'You', questions: [
      { id: 'name', type: 'shortText', label: 'Name', required: true },
      { id: 'pets', type: 'radio', label: 'Pets?', settings: { choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } },
      { id: 'which', type: 'shortText', label: 'Which?', required: true, showWhen: { match: 'all', conditions: [{ question: 'pets', operator: 'is', value: 'yes' }] } },
    ] },
    { id: 'p2', questions: [{ id: 'age', type: 'number', label: 'Age', help: 'In **years**, see [why](https://example.com) or [not](javascript:alert)', settings: { min: 1 } }, { id: 'ok', type: 'checkbox', label: 'I agree', required: true }] },
  ],
}
const form = { id: 7, version: 3, definition }
const button = (name: string) => screen.getByRole('button', { name })
const box = (name: RegExp) => screen.getByRole('textbox', { name })
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); sessionStorage.clear(); Element.prototype.scrollIntoView = () => {} })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function fill() {
  await user.click(button('Begin'))
  await user.type(box(/Name/), 'Ana')
  await user.click(button('Continue'))
  await user.type(box(/Age/), '41.5')
  await user.click(screen.getByRole('checkbox'))
}

describe('PayloadForm', () => {
  it('goes from welcome to thank you, and sends only checked answers', async () => {
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    const onSent = vi.fn()
    render(<PayloadForm form={form} send={send} onSent={onSent} locale="en" getToken={() => 'token'} />)
    await fill()
    await user.click(button('Send'))
    await screen.findByText('Thank you')
    expect(send).toHaveBeenCalledWith({ version: 3, key: expect.stringMatching(/^[0-9a-f]{32}$/), answers: { name: 'Ana', age: 41.5, ok: true }, locale: 'en', token: 'token' })
    expect(onSent).toHaveBeenCalledWith({ name: 'Ana', age: 41.5, ok: true }, {})
    expect(sessionStorage).toHaveLength(0)
  })

  it('stops at a missing answer, focuses it and explains', async () => {
    render(<PayloadForm form={form} />)
    await user.click(button('Begin'))
    await user.click(screen.getByLabelText('Yes'))
    await user.click(button('Continue'))
    expect(document.activeElement).toBe(box(/Name/))
    expect(box(/Name/)).toHaveProperty('ariaInvalid', 'true')
    expect(document.getElementById(box(/Name/).getAttribute('aria-describedby')!)?.textContent).toBe('Answer this question.')
    expect(box(/Which/).getAttribute('aria-invalid')).toBe('true')
    await user.click(screen.getByLabelText('No'))
    expect(screen.queryByRole('textbox', { name: /Which/ })).toBeNull()
  })

  it('keeps the same key when sending fails, so a retry can’t store two responses', async () => {
    const keys: string[] = []
    const send = vi.fn(async ({ key }: SendBody): Promise<SendResult> => {
      keys.push(key)
      if (keys.length === 1) throw new Error('offline')
      return keys.length === 2 ? { ok: false, error: 'unavailable' } : { ok: true }
    })
    render(<PayloadForm form={form} send={send} />)
    await fill()
    for (let i = 0; i < 2; i++) {
      await user.click(button('Send'))
      expect((await screen.findByRole('alert')).textContent).toMatch(/still here/)
    }
    await user.click(button('Send'))
    await screen.findByText('Thank you')
    expect(new Set(keys).size).toBe(1)
  })

  it('uses a new key when the answers changed since the last try', async () => {
    const sent: SendBody[] = []
    render(<PayloadForm form={form} send={async (body) => { sent.push(body); return sent.length < 3 ? { ok: false, error: 'unavailable' } : { ok: true } }} />)
    await fill()
    await user.click(button('Send'))
    await screen.findByRole('alert')
    await user.type(box(/Age/), '2')
    await user.click(button('Send'))
    await waitFor(() => expect(sent).toHaveLength(2))
    await user.click(button('Send'))
    await screen.findByText('Thank you')
    expect(sent[1]!.key).not.toBe(sent[0]!.key)
    expect(sent[2]!.key).toBe(sent[1]!.key)
  })

  it('takes no changes while it sends, and gives the focus back after a failure', async () => {
    let finish = (_: SendResult) => {}
    render(<PayloadForm form={form} send={() => new Promise((done) => { finish = done })} />)
    await fill()
    const age = box(/Age/) as HTMLInputElement
    age.focus()
    fireEvent.submit(age.form!)
    await screen.findByRole('button', { name: 'Sending…' })
    expect(age.closest('[inert]')).toBeTruthy()
    await user.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    finish({ ok: false, error: 'unavailable' })
    await screen.findByRole('alert')
    expect(age.closest('[inert]')).toBeNull()
    expect(age.value).toBe('41.5')
  })

  it('takes over the colors and spacing of the page it is in', async () => {
    const { container } = render(<PayloadForm form={form} style={{ '--pf-bg': 'transparent', '--pf-text': 'var(--foreground)', '--pf-space-inline': '0px' }} />)
    const { style } = container.querySelector<HTMLElement>('.pf')!
    expect(['--pf-bg', '--pf-text', '--pf-space-inline'].map((name) => style.getPropertyValue(name))).toEqual(['transparent', 'var(--foreground)', '0px'])
    // What the page doesn't set still comes from the form's own design.
    expect(style.getPropertyValue('--pf-accent')).toMatch(/^#/)
  })

  it('keeps answers of the same form number on another path apart', async () => {
    const { rerender } = render(<PayloadForm form={form} path="/a" />)
    await user.click(button('Begin'))
    await user.type(box(/Name/), 'Ana')
    rerender(<PayloadForm form={form} path="/b" />)
    await user.click(button('Begin'))
    expect((box(/Name/) as HTMLInputElement).value).toBe('')
  })

  it('starts again when it gets another form', async () => {
    const { rerender } = render(<PayloadForm form={form} />)
    await user.click(button('Begin'))
    await user.type(box(/Name/), 'Ana')
    rerender(<PayloadForm form={{ ...form, id: 8 }} />)
    await user.click(button('Begin'))
    expect((box(/Name/) as HTMLInputElement).value).toBe('')
  })

  it('checks each answer as it was typed, not what a check made of it', async () => {
    const cents: QuestionType = { name: 'price', kind: 'number', parse: (value) => (typeof value === 'string' ? { value: Math.round(Number(value) * 100) } : { error: { code: 'invalid' } }) }
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={{ id: 9, version: 1, definition: { pages: [{ id: 'p', questions: [{ id: 'price', type: 'price', label: 'Price' }] }] } }} questionTypes={[cents]} components={{ price: ({ controlProps, value, onChange }) => <input {...controlProps} value={(value as string) ?? ''} onChange={(event) => onChange(event.target.value)} /> }} send={send} />)
    await user.type(box(/Price/), '2.5')
    await user.click(button('Send'))
    await screen.findByText('Thank you')
    expect(send.mock.calls[0]![0].answers).toEqual({ price: '2.5' })
  })

  it('takes any number a browser lets people type', async () => {
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm form={{ id: 9, version: 1, definition: { pages: [{ id: 'p', questions: [{ id: 'n', type: 'number', label: 'How many' }] }] } }} send={send} />)
    await user.type(box(/How many/), '1e21')
    await user.click(button('Send'))
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send.mock.calls[0]![0].answers).toEqual({ n: 1e21 })
  })

  it('goes back to a question the server refuses', async () => {
    render(<PayloadForm form={form} send={async () => ({ ok: false, error: 'invalidAnswers', answers: { name: { code: 'tooLong', limit: 2 } } })} />)
    await fill()
    await user.click(button('Send'))
    expect(await screen.findByText('Use 2 characters or fewer.')).toBeTruthy()
    expect(document.activeElement).toBe(box(/Name/))
  })

  it('takes over a change published in the meantime and keeps the answers', async () => {
    const next = structuredClone(definition)
    next.pages[1]!.questions.push({ id: 'city', type: 'shortText', label: 'City', required: true })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return url.endsWith('/live') ? Response.json({ id: 7, version: 4, definition: next }) : Response.json({ ok: false, error: 'formChanged' }, { status: 409 })
    })
    render(<PayloadForm form={form} serverURL="https://cms.example.com" />)
    await fill()
    await user.click(button('Send'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/was updated/)
    expect(calls).toEqual(['https://cms.example.com/api/forms/7/submit', 'https://cms.example.com/api/forms/7/live'])
    expect(document.activeElement).toBe(box(/City/))
    expect((box(/Age/) as HTMLInputElement).value).toBe('41.5')
  })

  it('says so when the form has closed', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ok: false, error: 'closed' }, { status: 410 }))
    render(<PayloadForm form={form} />)
    await fill()
    await user.click(button('Send'))
    expect(await screen.findByText('This form is closed')).toBeTruthy()
  })

  it('keeps answers through a reload, unless told not to', async () => {
    const first = render(<PayloadForm form={form} />)
    await user.click(button('Begin'))
    await user.type(box(/Name/), 'Ana')
    first.unmount()
    const second = render(<PayloadForm form={form} />)
    await user.click(button('Begin'))
    expect((box(/Name/) as HTMLInputElement).value).toBe('Ana')
    second.unmount()
    render(<PayloadForm form={form} remember={false} />)
    await user.click(button('Begin'))
    expect((box(/Name/) as HTMLInputElement).value).toBe('')
  })

  it('formats text without ever writing HTML', async () => {
    render(<PayloadForm form={{ ...form, definition: { pages: [{ ...definition.pages[1]!, title: '<img src=x onerror=alert(1)>' }] } }} />)
    expect(screen.getByRole('link', { name: 'why' }).getAttribute('href')).toBe('https://example.com')
    expect(screen.queryByRole('link', { name: 'not' })).toBeNull()
    expect(document.querySelector('strong')?.textContent).toBe('years')
    expect(document.querySelector('img')).toBeNull()
  })

  it('shows a custom question type with its own control', async () => {
    const color: QuestionType = { name: 'color', kind: 'text', parse: (value) => (/^#/.test(String(value)) ? { value } : { error: { code: 'invalid' } }) }
    const send = vi.fn(async (_: SendBody): Promise<SendResult> => ({ ok: true }))
    render(<PayloadForm
      form={{ ...form, definition: { pages: [{ id: 'p', questions: [{ id: 'c', type: 'color', label: 'Color' }] }] } }} send={send} questionTypes={[color]}
      components={{ color: ({ value, onChange, controlProps }) => <input {...controlProps} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)} /> }}
    />)
    await user.type(screen.getByLabelText('Color'), '#abc')
    await user.click(button('Send'))
    await waitFor(() => expect(send.mock.calls[0]![0].answers).toEqual({ c: '#abc' }))
  })

  it('reports answers without looping when the parent renders on every report', async () => {
    let renders = 0
    function Parent() {
      const [, set] = useState<unknown>()
      renders++
      return <PayloadForm form={form} questionTypes={[]} onChange={(values) => set({ ...values })} />
    }
    render(<Parent />)
    await user.click(button('Begin'))
    await user.type(box(/Name/), 'Ana')
    expect(renders).toBeLessThan(10)
  })

  it('renders on the server', () => {
    for (const { id, definition } of templates) expect(renderToString(<PayloadForm form={{ id, version: 1, definition }} />)).toContain('class="pf"')
  })

  it.each(templates.map(({ id, definition }) => [id, definition] as const))('%s has no accessibility problems axe can find', async (id, definition) => {
    const { container } = render(<PayloadForm form={{ id, version: 1, definition: { ...definition, welcome: undefined, design: { ...definition.design!, display: 'page' } } }} />)
    // jsdom has no layout, so contrast is checked by the template tests instead.
    const { violations } = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([])
  })
})
