import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Config } from 'payload'
import { expect, it } from 'vitest'
import { formsPlugin } from '../../src/index.js'

const build = async (i18n?: Config['i18n']) => (await formsPlugin()({ collections: [], i18n } as unknown as Config)) as any
const languages = { en: {}, de: {}, fr: {}, nl: {} } as unknown as NonNullable<Config['i18n']>['supportedLanguages']
const forms = (config: any) => config.collections.find(({ slug }: { slug: string }) => slug === 'forms')
const field = (config: any, name: string) => forms(config).fields.find((one: { name?: string }) => one.name === name)
const tab = (config: any, name: string) => forms(config).admin.components.views.edit[name].tab.label

it('says what things are called in the languages of the admin panel', async () => {
  const config = await build({ supportedLanguages: languages, translations: { nl: { payloadForms: { Forms: 'Formulieren' } }, de: { payloadForms: { Form: 'Fragebogen' } } } as never })
  expect(forms(config).labels).toEqual({ singular: { en: 'Form', de: 'Fragebogen', fr: 'Formulaire' }, plural: { en: 'Forms', de: 'Formulare', fr: 'Formulaires', nl: 'Formulieren' } })
  expect(field(config, 'title')).toMatchObject({ label: { en: 'Title', de: 'Titel' }, admin: { description: { de: 'Für Ihr Team. Besucher sehen ihn nicht.' } } })
  // As Payload does for a tab: it looks the text up in the language in use, and gives back the name of one it doesn't find.
  const t = (language: string) => (key: string) => { const [group, name] = key.split(':') as [string, string]; return config.i18n.translations[language]?.[group]?.[name] ?? key }
  expect(['de', 'fr', 'nl', 'en'].map((language) => tab(config, 'responses')({ t: t(language) }))).toEqual(['Einsendungen', 'Envois', 'Responses', 'Responses'])
  // Payload logs each name it doesn't find.
  expect(['en', 'nl'].map((language) => config.i18n.translations[language].payloadForms.Details)).toEqual(['Details', 'Details'])
  expect(config.i18n.translations.de.payloadForms).toMatchObject({ Form: 'Fragebogen', Insights: 'Auswertung' })
})

it('leaves a site in English alone', async () => {
  const config = await build()
  expect([forms(config).labels.singular, tab(config, 'insights'), field(config, 'keepDays').label, config.i18n]).toEqual(['Form', 'Insights', 'Keep Days', undefined])
})

it('has a dictionary for each language of the builder', async () => {
  const names = readdirSync(resolve(import.meta.dirname, '../../src/builder/languages')).map((file) => file.replace('.ts', ''))
  const config = await build({ supportedLanguages: Object.fromEntries(names.map((name) => [name, {}])) as never })
  expect(Object.keys(forms(config).labels.singular)).toEqual(['en', ...names])
  expect(join(...names)).toBe('de/es/fr')
})
