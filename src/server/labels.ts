import type { Config } from 'payload'
import type { Dictionary, Texts } from '../builder/translate.js'
import { de } from '../builder/languages/de.js'
import { es } from '../builder/languages/es.js'
import { fr } from '../builder/languages/fr.js'

const DICTIONARIES: Readonly<Record<string, Dictionary>> = { de, es, fr }

export interface Labels {
  /** A label or description in each language of the admin panel. A plain text where English is the only one, so that a site's `overrides` can go on using it as such. */
  label: (text: string) => string
  /** Payload takes no object for the name of a tab, but it does look it up among its translations. */
  tab: (text: string) => string
  /** The Payload config's own, with what tabs need. */
  i18n: Config['i18n']
}

const TABS = ['Responses', 'Insights', 'Details']

/** `i18n.translations.de.payloadForms` of the Payload config changes or adds texts, by the English ones. */
export function labelsOf(i18n: Config['i18n']): Labels {
  const translations = (i18n?.translations ?? {}) as Readonly<Record<string, { payloadForms?: Texts } | undefined>>
  const languages = Object.keys(i18n?.supportedLanguages ?? {}).filter((language) => language !== 'en' || translations.en?.payloadForms)
  if (!languages.length) return { label: (text) => text, tab: (text) => text, i18n }
  const find = (language: string, text: string): string | undefined => {
    const found = translations[language]?.payloadForms?.[text] ?? DICTIONARIES[language]?.texts[text]
    return typeof found === 'object' ? found.other : found
  }
  return {
    // English first: that is what Payload falls back to.
    label: (text) => ({ en: text, ...Object.fromEntries(languages.flatMap((language) => { const found = find(language, text); return found === undefined ? [] : [[language, found]] })) }) as unknown as string,
    tab: (text) => ((({ t }: { t: (key: string) => string }) => {
      const key = `payloadForms:${text}`
      const found = t(key)
      return found === key ? text : found
    }) as unknown as string),
    i18n: {
      ...i18n,
      // English and languages without a translation too, because Payload logs each name it doesn't find.
      translations: { ...translations, ...Object.fromEntries(['en', ...languages.filter((language) => language !== 'en')].map((language) => [language, {
        ...translations[language],
        payloadForms: { ...Object.fromEntries(TABS.map((text) => [text, find(language, text) ?? text])), ...translations[language]?.payloadForms },
      }])) } as NonNullable<Config['i18n']>['translations'],
    },
  }
}
