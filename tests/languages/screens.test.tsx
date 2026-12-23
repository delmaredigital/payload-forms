// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftForm, type DraftResult } from '../../src/builder/DraftForm.js'
import { Language } from '../../src/builder/translate.js'
import type { FormDefinition } from '../../src/core/index.js'
import { createAdminExtension, useT } from '../../src/extend/index.js'

let site: Record<string, string> | undefined
let doc: any
let saved: any[]
const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
const settings: any = { slugs, extensions: [{ name: 'seats', version: 1, admin: true }], actions: [{ name: 'crm', label: 'CRM' }, { name: 'seats/book', label: 'Book a seat' }] }
vi.mock('@payloadcms/ui', () => ({
  DefaultEditView: () => null, SetStepNav: () => null, useAuth: () => ({ user: { email: 'me@example.com' } }), useDocumentDrawerContext: () => undefined, useListDrawer: () => [() => null, () => null, {}],
  useConfig: () => ({ config: { collections: [], serverURL: '', routes: { api: '/api', admin: '/admin' } }, getEntityConfig: () => ({ admin: { custom: { payloadForms: settings } } }) }),
  useDocumentInfo: () => ({ id: doc?.id, data: doc, collectionSlug: 'forms', hasSavePermission: true, hasDeletePermission: true, hasPublishedDoc: false, setDocumentTitle: () => {} }),
  useTranslation: () => ({ i18n: { language: 'de', translations: { ...(site && { payloadForms: site }) } } }),
}))
vi.mock('next/navigation.js', () => ({ useRouter: () => ({ push: () => {} }) }))
const { FormBuilder } = await import('../../src/admin/index.js')
const { Inbox } = await import('../../src/admin/Responses.js')
const { InsightsView } = await import('../../src/admin/Insights.js')
const { createRequest } = await import('../../src/admin/request.js')

const definition: FormDefinition = { pages: [
  { id: 'p', questions: [{ id: 'who', type: 'shortText', label: 'Your name' }, { id: 'meal', type: 'radio', label: 'Meal', settings: { choices: [{ id: 'a', label: 'Stew' }, { id: 'b', label: 'Soup' }] } }] },
  { id: 'p2', questions: [{ id: 'why', type: 'longText', label: 'Why?', showWhen: { match: 'any', conditions: [{ question: 'meal', operator: 'is', value: 'a' }, { question: 'who', operator: 'notAnswered' }] } }] },
] }
const german = (children: ReactNode) => <Language language="de">{children}</Language>
let docs: any[]
let user = userEvent.setup()
beforeEach(() => {
  sessionStorage.clear()
  user = userEvent.setup()
  site = undefined
  saved = []
  doc = { id: 7, title: 'Sign up', definition, updatedAt: '2026-12-01T10:00:00Z', _status: 'draft' }
  docs = [1, 2].map((id) => ({ id, version: 1, status: 'new', createdAt: `2026-12-0${id}T10:00:00Z`, answers: { who: 'Ada', meal: 'a' } }))
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  vi.stubGlobal('fetch', vi.fn(async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    const url = new URL(address, 'http://x')
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (method === 'PATCH' && url.pathname.startsWith('/api/forms')) {
      saved.push(JSON.parse(body as string))
      if (saved.at(-1)._status === 'published') return reply({ errors: [{ message: 'This form has responses, so only someone who has access to them now can move it.' }] }, 403)
      doc = { ...doc, ...saved.at(-1), id: 7, updatedAt: new Date().toISOString() }
      return reply({ doc })
    }
    if (url.pathname === '/api/form-versions') return reply({ docs: [{ id: 1, number: 1, definition }] })
    if (url.pathname === '/api/form-deliveries') return reply({ docs: [{ id: 5, followUp: { id: 'f', type: 'action', action: 'crm' }, status: 'failed', attempts: 6, error: 'The other side answered with status 500.' }] })
    if (url.pathname.startsWith('/api/form-responses')) return reply({ docs, totalDocs: docs.length, totalPages: 1 })
    return reply({ docs: [] })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
// The texts are on their way when it first shows.
const show = async (what: ReactNode) => { let shown!: ReturnType<typeof render>; await act(async () => { shown = render(what) }); return shown }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** Everything on the screen, as people see or hear it. */
const said = (container: HTMLElement) => [container.textContent, ...[...container.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((one) => ['aria-label', 'title', 'placeholder'].map((name) => one.getAttribute(name)))].join('\n')

describe('in German', () => {
  it('the builder says what the form does', async () => {
    const { container } = await show(<FormBuilder />)
    expect(await screen.findByRole('button', { name: 'Veröffentlichen' })).toBeTruthy()
    await user.click(within(screen.getByRole('navigation', { name: 'Gliederung des Formulars' })).getByText('Why?'))
    expect(screen.getByRole('heading', { name: 'Langer Text' })).toBeTruthy()
    expect(screen.getByText('Diese Frage erscheint, wenn „Meal“ „Stew“ ist oder „Your name“ nicht beantwortet ist.')).toBeTruthy()
    expect(screen.getByText('Erscheint, wenn „Meal“ „Stew“ ist oder „Your name“ nicht beantwortet ist')).toBeTruthy()
    for (const tab of ['Einstellungen', 'Design', 'Test']) {
      await user.click(button(tab))
      // What visitors read has its own languages.
      const ours = container.cloneNode(true) as HTMLElement
      ours.querySelector('.pf')?.remove()
      expect(said(ours)).not.toMatch(/\b(the|this|your (?!name)|what|when|question|page)\b/i)
    }
  })

  it('a new question starts in German, and its label still waits for the real one', async () => {
    await show(<FormBuilder />)
    await user.click(await screen.findByRole('button', { name: 'Danach eine Frage hinzufügen' }))
    await user.click(button('Eine Option'))
    await waitFor(() => expect(saved.at(-1)?.definition.pages[0].questions.find(({ label }: { label: string }) => label === 'Neue Frage')).toMatchObject({ label: 'Neue Frage', settings: { choices: [{ label: 'Erste Option' }, { label: 'Zweite Option' }] } }), { timeout: 3000 })
  })

  it('a problem that the core found keeps the words of the form', async () => {
    doc.followUps = [{ id: 'f', type: 'action', action: 'crm', inputs: {} }]
    settings.actions[0].inputs = [{ name: 'to', label: 'The page', required: true }]
    doc.definition = { pages: [{ id: 'p', questions: [{ id: 'a', type: 'shortText', label: '' }, { id: 'b', type: 'image', label: 'The label' }] }] }
    await show(<FormBuilder />)
    await user.click(await screen.findByRole('button', { name: 'Veröffentlichen' }))
    const problems = screen.getByRole('list', { name: 'Vor dem Veröffentlichen zu beheben' })
    expect(problems.textContent).toContain('Die Frage darf nicht leer sein.')
    expect(problems.textContent).toContain('Wählen Sie ein Bild.')
    cleanup()
    doc.definition = definition
    await show(<FormBuilder />)
    await user.click(await screen.findByRole('button', { name: 'Veröffentlichen' }))
    expect(document.body.textContent).toContain('Folgeaktion 1: Wählen Sie die Frage für „The page“.')
    settings.actions[0].inputs = undefined
  })

  it('an answer of the server is translated too', async () => {
    await show(<FormBuilder />)
    await user.click(await screen.findByRole('button', { name: 'Veröffentlichen' }))
    expect(await screen.findByText(/Dieses Formular hat Einsendungen\. Deshalb kann es nur jemand verschieben/)).toBeTruthy()
  })

  it.each([[0, '0 Einsendungen'], [1, '1 Einsendung'], [2, '2 Einsendungen']])('the inbox counts %i as “%s”', async (count, text) => {
    docs = docs.slice(0, count)
    await show(german(<Inbox form={3} settings={{ slugs, actions: [], encrypted: false } as never} request={createRequest('/api')} adminPage={(path) => path} />))
    expect(await screen.findByText(text)).toBeTruthy()
  })

  it('the inbox shows a response', async () => {
    const { container } = await show(german(<Inbox form={3} settings={settings} request={createRequest('/api')} adminPage={(path) => path} />))
    await user.click((await screen.findAllByRole('row'))[1]!.querySelectorAll('td')[2]!)
    expect(await screen.findByText('Was danach geschah')).toBeTruthy()
    expect(await screen.findByText('Die Gegenseite hat mit dem Status 500 geantwortet.')).toBeTruthy()
    expect(container.textContent).toContain('01.12.2026')
    expect(said(container)).not.toMatch(/\b(the|this|response|answer|assigned|done|older)\b/i)
    await user.click(screen.getByRole('checkbox', { name: 'Alle auf dieser Seite auswählen' }))
    await user.click(within(screen.getByRole('group', { name: 'Ausgewählte Einsendungen' })).getByRole('button', { name: 'Löschen' }))
    expect(screen.getByText('2 Einsendungen löschen?')).toBeTruthy()
  })

  it('the insights write numbers and dates in German', async () => {
    vi.stubGlobal('fetch', vi.fn(async (address: string) => Response.json(address.includes('versions') ? { docs: [{ id: 1, number: 1, definition }] } : {
      from: '2026-11-23', partial: false, visits: { from: '2026-12-20', opened: 2000, started: 1000, sent: 5, deleted: 1, before: 2 },
      pages: { since: '2026-12-12', list: [{ id: 'p', reached: 1800, stopped: 900 }, { id: 'p2', reached: 0, stopped: 0 }] },
      answers: { total: 8210, read: 5000, unreadable: 1, questions: [{ id: 'who', asked: 80, answered: 60 }, { id: 'meal', asked: 80, answered: 80, picks: [['a', 79], ['b', 1]] }, { id: 'why', asked: 0, answered: 0 }] },
      withheld: { pages: [], questions: [] },
    })))
    const { container } = await show(german(<InsightsView form={3} slugs={slugs as never} request={createRequest('/api')} />))
    expect(await screen.findByText(/Seit 23\.11\.2026/)).toBeTruthy()
    for (const text of ['5 · <1 %', 'Besuche werden seit 20.12.2026 gezählt. 2 Einsendungen von davor sind nur in den Antworten unten enthalten.', '1 weitere Einsendung wurde inzwischen gelöscht. Sie ist hier nicht mitgezählt.', 'Aus den neuesten 5.000 von 8.210 Einsendungen. 1 Einsendung lässt sich mit dem aktuellen Schlüssel nicht lesen.', '80 von 80 haben geantwortet.', '900 von 1.800 · 50 %']) {
      expect(container.textContent!.replace(/\u00a0/g, ' ')).toContain(text)
    }
    expect(said(container)).not.toMatch(/\b(the|this|response|of|answered|people)\b/i)
  })

  it('a site changes a text everywhere, and the builder’s own prop comes first', async () => {
    site = { Publish: 'Freigeben', Test: 'Ausprobieren' }
    await show(<FormBuilder translations={{ de: { Test: 'Probe' } }} />)
    expect(await screen.findByRole('button', { name: 'Freigeben' })).toBeTruthy()
    expect(button('Probe')).toBeTruthy()
    expect(button('Einstellungen')).toBeTruthy()
  })

  it('an extension translates its own panel, name, actions and problems', async () => {
    const Panel = () => { const t = useT(); return <p>{t('{count} seats', { count: 1200 })} {t('Delete')}</p> }
    const Seats = createAdminExtension({
      name: 'seats', label: 'Seats', panels: { form: Panel }, check: ({ settings }) => (settings ? [] : [{ message: 'Say how many rows “Hall A” has.' }]),
      translations: { de: { Seats: 'Sitzplätze', '{count} seats': '{count} Plätze', 'Say how many rows “{name}” has.': 'Geben Sie an, wie viele Reihen „{name}“ hat.', 'Book a seat': 'Sitzplatz buchen', Settings: 'Nur im eigenen Panel' } },
    })
    await show(<Seats><FormBuilder /></Seats>)
    await user.click(await screen.findByRole('button', { name: 'Einstellungen' }))
    expect(screen.getByRole('heading', { name: 'Sitzplätze' }).closest('section')!.textContent).toContain('1.200 Plätze Löschen')
    expect(button('Sitzplatz buchen')).toBeTruthy()
    await user.click(button('Veröffentlichen'))
    expect(screen.getByText('Geben Sie an, wie viele Reihen „Hall A“ hat.')).toBeTruthy()
  })
})

describe('a draft', () => {
  const drafted = async (language: string, result: DraftResult, text = 'Hallo') => {
    const { container } = await show(<Language language={language}><DraftForm draft={async () => result} onUse={() => {}} cover={() => null} /></Language>)
    await user.click(await screen.findByRole('textbox'))
    await user.paste(text)
    const [write] = screen.getAllByRole<HTMLButtonElement>('button')
    if (!write!.disabled) await user.click(write!)
    return container.textContent
  }
  const found = (labels: number): DraftResult => ({ ok: true, name: '', definition, withoutRule: ['who'], leftOut: Array.from({ length: labels }, (_, index) => `Q${index + 1}`) })

  it('says in whole sentences what to look at', async () => {
    const german = await drafted('de', found(7))
    expect(german).toContain('3 Fragen auf 2 Seiten')
    expect(german).toContain('Vorerst immer sichtbar, weil die Regel nicht funktioniert hat: „Your name“. Im Editor können Sie eine hinzufügen.')
    expect(german).toContain('Nicht im Entwurf, weil es sich nicht einrichten ließ: „Q1“, „Q2“, „Q3“, „Q4“, „Q5“ und 2 weitere.')
    cleanup()
    expect(await drafted('fr', found(6))).toContain('«\u00a0Q5\u00a0» et 1 autre.')
    cleanup()
    expect(await drafted('fr', found(7))).toContain('«\u00a0Q5\u00a0» et 2 autres.')
  })
  it('says what went wrong', async () => {
    expect(await drafted('de', { ok: false, error: 'tooMany' })).toContain('Zu viele Entwürfe in kurzer Zeit.')
    cleanup()
    expect(await drafted('es', { ok: false, error: 'failed' })).toContain('El borrador no salió bien. Inténtelo de nuevo en un momento.')
    cleanup()
    expect(await drafted('de', { ok: false }, 'x'.repeat(12_000))).toContain('Das ist zu lang. Verwenden Sie höchstens 10.000 Zeichen. 12.000 von 10.000 Zeichen')
  })
})
