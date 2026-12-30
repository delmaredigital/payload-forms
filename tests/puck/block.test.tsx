// @vitest-environment jsdom
import { Puck, Render, type Config } from '@puckeditor/core'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { renderToString } from 'react-dom/server'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFormBlock, FormsProvider } from '../../src/puck/index.js'
import { de } from '../../src/languages/de.js'
import type { FormDefinition } from '../../src/core/index.js'

// Puck looks for this as soon as it is loaded.
vi.hoisted(() => { globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } })

const definition: FormDefinition = { pages: [{ id: 'p', questions: [{ id: 'n', type: 'shortText', label: 'Name' }] }] }
const live = { id: 7, version: 1, definition }
const config: Config = { components: { Form: createFormBlock() } }
const page = (form: unknown) => ({ root: {}, content: [{ type: 'Form', props: { id: 'x', form } }] })
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/forms/7/live' ? Response.json(live) : Response.json({ ok: false, error: url.includes('/8/') ? 'closed' : 'notFound' }, { status: 404 })))) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the Puck block', () => {
  it('fits a real Puck config and loads its form', async () => {
    render(<Render config={config} data={page({ id: 7, title: 'x' })} />)
    expect(await screen.findByRole('textbox', { name: 'Name' })).toBeTruthy()
  })
  it('shows a form from the server at once, without a request', () => {
    const html = renderToString(<FormsProvider forms={{ 7: live }}><Render config={config} data={page({ id: 7 })} /></FormsProvider>)
    expect(html).toContain('Name')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('shows the form that the server put into the block, without a request', () => {
    const data = page({ id: 7 })
    const html = (loaded: unknown) => renderToString(<Render config={config} data={{ ...data, content: [{ type: 'Form', props: { ...data.content[0]!.props, loaded } }] } as never} />)
    expect(html(live)).toContain('Name')
    expect(html({ ...live, id: '7' })).toContain('Name')
    expect(fetch).not.toHaveBeenCalled()
    // Not this form, or not a form at all: the browser loads the right one.
    for (const wrong of [{ ...live, id: 8 }, { id: 7 }, { id: 7, definition: { pages: 'x' } }, 'x', [], null]) expect(html(wrong)).not.toContain('Name')
  })
  it('explains itself when a form is closed or gone, and survives broken page data', async () => {
    render(<Render config={config} data={page({ id: 8 })} />)
    expect(await screen.findByText('This form is closed')).toBeTruthy()
    cleanup()
    render(<Render config={config} data={page({ id: 'a/b?c' })} />)
    expect(await screen.findByText('This form isn’t available right now.')).toBeTruthy()
    expect(fetch).toHaveBeenLastCalledWith('/api/forms/a%2Fb%3Fc/live', expect.anything())
    cleanup()
    for (const broken of [null, undefined, 'x', 4, [], { id: {} }]) { render(<Render config={config} data={page(broken)} />); cleanup() }
  })
  it('can be made on the server, where payload-puck reads the config that renders pages', async () => {
    // A function from a "use client" module can't be called there. What it renders can be one.
    const source = (file: string) => readFile(`src/${file}`, 'utf8')
    expect(await source('puck/index.tsx')).not.toContain('use client')
    expect(await source('react/FormLoader.tsx')).toMatch(/^'use client'/)
  })
  it('keeps only which form it is, because everyone can read a page', async () => {
    const { form } = createFormBlock().fields
    vi.mocked(fetch).mockResolvedValue(Response.json({ docs: [{ id: 7, title: 'Sign up', definition, followUps: ['secret'] }] }))
    const [doc] = await form.fetchList({ query: 'sign' })
    expect(form.mapProp(doc!)).toEqual({ id: 7 })
    expect(new URL(vi.mocked(fetch).mock.lastCall![0] as string, 'http://x').searchParams.get('where[and][1][title][like]')).toBe('sign')
  })
  it('looks up the name for the editor', async () => {
    const { form } = createFormBlock().fields
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 7, title: 'Sign up' }))
    render(<>{form.getItemSummary({ id: 7 })}</>)
    expect(await screen.findByText('Sign up')).toBeTruthy()
    expect(vi.mocked(fetch).mock.lastCall![0]).toBe('/api/forms/7?depth=0')
    cleanup()
    // Someone who may edit pages, but not see forms.
    vi.mocked(fetch).mockResolvedValue(Response.json({ errors: [] }, { status: 403 }))
    render(<>{form.getItemSummary({ id: 8 })}</>)
    await waitFor(() => expect(vi.mocked(fetch).mock.lastCall![0]).toBe('/api/forms/8?depth=0'))
    expect(screen.getByText('Form')).toBeTruthy()
  })

  describe('in another language', () => {
    const editorTexts = { form: 'Formular', choose: 'Formular auswählen', untitled: 'Formular ohne Namen', none: 'Nichts gefunden.', loadFailed: 'Laden fehlgeschlagen.', empty: 'Wählen Sie ein Formular aus.', unavailable: 'Dieses Formular ist nicht veröffentlicht.' }
    const editing = (block: ReturnType<typeof createFormBlock>, form: unknown) => render(<>{block.render({ form: form as never, puck: { isEditing: true } })}</>)

    it('shows the form in it without a provider, as in the editor', async () => {
      // `languages` alone doesn't say which of them.
      editing(createFormBlock({ locale: 'de', languages: { de } }), { id: 7 })
      expect(await screen.findByText('Senden')).toBeTruthy()
      cleanup()
      render(<Render config={{ components: { Form: createFormBlock({ locale: 'de', languages: { de } }) } }} data={page({ id: 8 })} />)
      expect(await screen.findByText('Dieses Formular ist geschlossen')).toBeTruthy()
    })
    it('says everything to editors in the site’s words', async () => {
      const block = createFormBlock({ label: 'Anmeldung', editorTexts })
      const { form } = block.fields
      expect([block.label, form.label, form.placeholder, form.getItemSummary(null)]).toEqual(['Anmeldung', 'Formular', 'Formular auswählen', 'Formular'])
      expect([form.mapRow({ title: 'Sommerfest' }), form.mapRow({})]).toEqual([{ Formular: 'Sommerfest' }, { Formular: 'Formular ohne Namen' }])
      editing(block, null)
      expect(screen.getByText(editorTexts.empty)).toBeTruthy()
      cleanup()
      editing(block, { id: 8 })
      expect(await screen.findByText(editorTexts.unavailable)).toBeTruthy()
      cleanup()
      vi.mocked(fetch).mockResolvedValue(Response.json({ errors: [] }, { status: 403 }))
      render(<>{form.getItemSummary({ id: 8 })}</>)
      expect(screen.getByText('Formular')).toBeTruthy()
    })
    it('says in Puck’s own list that it can’t be loaded, and tries again', async () => {
      const user = userEvent.setup()
      const refused = () => Response.json({ errors: [] }, { status: 403 })
      vi.mocked(fetch).mockImplementation(async () => refused())
      const { container } = render(
        <Puck config={{ components: { Form: createFormBlock({ editorTexts }) } }} data={page(null) as never} ui={{ itemSelector: { index: 0, zone: 'root:default-zone' } }} iframe={{ enabled: false }}><Puck.Fields /></Puck>,
      )
      await user.click(await screen.findByRole('button', { name: editorTexts.choose }))
      expect(await screen.findByText(editorTexts.loadFailed)).toBeTruthy()
      const loading = () => document.querySelector('[class*="ExternalInputModal--isLoading"]')
      expect([loading(), document.querySelectorAll('tbody tr').length, container.textContent!.includes(editorTexts.none)]).toEqual([null, 0, false])
      const search = screen.getByRole('button', { name: 'Search' })
      // Without a connection.
      vi.mocked(fetch).mockImplementation(async () => { throw new TypeError('Failed to fetch') })
      await user.click(search)
      expect(await screen.findByText(editorTexts.loadFailed)).toBeTruthy()
      // Something else answered, such as a proxy.
      for (const odd of [{ errors: [] }, { docs: {} }]) {
        vi.mocked(fetch).mockImplementation(async () => Response.json(odd))
        await user.click(search)
        await waitFor(() => expect(loading()).toBeNull())
        expect(screen.getByText(editorTexts.loadFailed)).toBeTruthy()
      }
      vi.mocked(fetch).mockImplementation(async () => Response.json({ docs: [] }))
      await user.click(search)
      expect(await screen.findByText(editorTexts.none)).toBeTruthy()
      vi.mocked(fetch).mockImplementation(async () => Response.json({ docs: [{ id: 7, title: 'Sommerfest' }] }))
      await user.click(search)
      expect(await screen.findByText('Sommerfest')).toBeTruthy()
      expect(screen.queryByText(editorTexts.loadFailed) ?? screen.queryByText(editorTexts.none)).toBeNull()
    })
    it('stays English where the site says nothing', () => {
      const { form } = createFormBlock({ editorTexts: { form: 'Formular' } }).fields
      expect([form.label, form.placeholder]).toEqual(['Formular', 'Choose a form'])
    })
  })
})
