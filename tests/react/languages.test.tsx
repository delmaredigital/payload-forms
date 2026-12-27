// @vitest-environment jsdom
import { readdirSync } from 'node:fs'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FormLoader, FormsProvider, PayloadForm, defaultTexts, type VisitorExtension } from '../../src/react/index.js'
import { de } from '../../src/languages/de.js'
import { deInformal } from '../../src/languages/de-informal.js'
import { fr } from '../../src/languages/fr.js'

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals() })
const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([hole]) => hole).sort()

const codes = readdirSync('src/languages').map((file) => file.replace('.ts', ''))
it.each(codes)('%s has every text, with the same values in it', async (code) => {
  // `de-informal` has `deInformal`.
  const texts = (await import(`../../src/languages/${code}.ts`))[code.replace(/-(\w)/, (_, letter: string) => letter.toUpperCase())] as Record<string, string>
  expect(Object.keys(texts).sort()).toEqual(Object.keys(defaultTexts).sort())
  for (const [key, text] of Object.entries(texts)) {
    expect([key, holes(text)]).toEqual([key, holes(defaultTexts[key]!)])
    expect(text.trim()).toBe(text)
    // Straight quotes are a sign of haste, and an untranslated text of a mistake.
    expect(text).not.toMatch(/["']/)
    if (text.length > 12) expect(text).not.toBe(defaultTexts[key])
  }
})

it('has an informal German that never turns formal', () => {
  // “Sie” can also mean “they”. Those sentences are worded without it, so that this needs no exceptions.
  for (const text of Object.values(deInformal)) expect(text).not.toMatch(/\b(Sie|Ihnen|Ihr(e[mnrs]?)?)\b/)
  // Whatever addresses someone formally in the other one has to be different here.
  for (const [key, text] of Object.entries(de)) if (/\b(Sie|Ihnen|Ihr(e[mnrs]?)?)\b/.test(text)) expect(deInformal[key]).not.toBe(text)
})

const form = { id: 7, version: 1, definition: { pages: [{ id: 'p', questions: [{ id: 'name', type: 'shortText', label: 'Name', required: true }] }] } }
const languages = { de, fr }

it('uses the language of the form, and the nearest one there is', async () => {
  const { container, rerender } = render(<FormsProvider languages={languages}><PayloadForm form={form} locale="de-AT" /></FormsProvider>)
  await userEvent.click(screen.getByRole('button', { name: 'Senden' }))
  expect(screen.getByText('Bitte beantworten Sie diese Frage.')).toBeTruthy()
  expect(container.querySelector('.pf')!.getAttribute('lang')).toBe('de-AT')
  rerender(<FormsProvider languages={languages}><PayloadForm form={form} locale="fr" /></FormsProvider>)
  expect(screen.getByRole('button', { name: 'Envoyer' })).toBeTruthy()
  // Nothing for this one, so English rather than another foreign language.
  rerender(<FormsProvider languages={languages}><PayloadForm form={form} locale="sv" /></FormsProvider>)
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
})

it('takes the informal German under the same language', async () => {
  render(<FormsProvider languages={{ de: deInformal }}><PayloadForm form={form} locale="de-CH" /></FormsProvider>)
  await userEvent.click(screen.getByRole('button', { name: 'Senden' }))
  expect(screen.getByText('Bitte beantworte diese Frage.')).toBeTruthy()
})

it('lets the site say it differently, and leaves an extension’s words where nobody translated them', () => {
  render(<FormsProvider languages={languages}><PayloadForm form={form} locale="de" messages={{ submit: 'Abschicken' }} /></FormsProvider>)
  expect(screen.getByRole('button', { name: 'Abschicken' })).toBeTruthy()
  expect(screen.getByText('(erforderlich)')).toBeTruthy()
})

it.each([[{ de }, 'Unknown row.'], [{ de: { ...de, 'seats/noRow': 'Reihe unbekannt.' } }, 'Reihe unbekannt.']])('finds the best words for an extension’s error', async (languages, text) => {
  const seats: VisitorExtension = { name: 'seats', messages: { noRow: 'Unknown row.' } }
  const send = async () => ({ ok: false as const, error: 'invalidAnswers', answers: { name: { code: 'seats/noRow' } } })
  render(<PayloadForm form={form} locale="de" languages={languages} extensions={[seats]} send={send} />)
  await userEvent.type(screen.getByRole('textbox'), 'Ada')
  await userEvent.click(screen.getByRole('button', { name: 'Senden' }))
  expect(await screen.findByText(text)).toBeTruthy()
})

it('says in the same language that a form isn’t there', async () => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'closed' }), { status: 410 }))
  render(<FormsProvider languages={languages}><FormLoader id={3} locale="de" /></FormsProvider>)
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Dieses Formular ist geschlossen'))
})

const fields = { id: 8, version: 1, definition: { pages: [{ id: 'p', questions: [
  { id: 'where', type: 'address', label: { en: 'Where', de: 'Wo' } }, { id: 'day', type: 'date', label: 'Day', settings: { min: '2026-05-31' } }, { id: 'n', type: 'number', label: 'N', settings: { max: 1.5 } },
] }] } }
it.each([['de_AT', 'de-AT', 'Wo'], ['DE_de', 'de-DE', 'Wo'], ['', undefined, 'Where'], ['not a locale', undefined, 'Where']])('takes the locale %j without a crash', (locale, lang, label) => {
  const { container } = render(<FormsProvider languages={languages}><PayloadForm form={fields} locale={locale} /></FormsProvider>)
  expect(container.querySelector('.pf')!.getAttribute('lang') ?? undefined).toBe(lang)
  expect(screen.getByRole('group', { name: new RegExp(label) })).toBeTruthy()
})

it('writes limits the way the language does', async () => {
  const { errorMessage } = await import('../../src/core/index.js')
  expect(errorMessage({ code: 'tooEarly', limit: '2026-05-31' }, de, 'de')).toMatch(/31\. Mai 2026/)
  expect(errorMessage({ code: 'tooLarge', limit: 1.5 }, fr, 'fr')).toMatch(/1,5/)
  expect(errorMessage({ code: 'fileType', limit: 'PDF, JPG' }, de, 'de')).toMatch(/PDF, JPG/)
})
