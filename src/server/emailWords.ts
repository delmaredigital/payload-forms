import type { Payload } from 'payload'
import { isRecord } from '../core/index.js'
import { localesFor } from '../core/util.js'

/*
 * The few words the plugin itself writes into emails, in the languages it has
 * for visitors. They address nobody, so they fit formal and informal emails
 * alike. A site changes or adds them where it does so for the admin panel:
 * `i18n.translations.de.payloadForms` of the Payload config, by the English ones.
 */

const WORDS = {
  de: { Yes: 'Ja', No: 'Nein' },
  es: { Yes: 'Sí', No: 'No' },
  fr: { Yes: 'Oui', No: 'Non' },
  it: { Yes: 'Sì', No: 'No' },
  nl: { Yes: 'Ja', No: 'Nee' },
  pt: { Yes: 'Sim', No: 'Não' },
} satisfies Record<string, Record<string, string>>
export type EmailWord = keyof (typeof WORDS)['de']

/** Payload writes `zhTw` for a language, and sites `zh-TW` or `zh_TW` for a locale. */
const plain = (code: string) => code.toLowerCase().replace(/[-_]/g, '')
function forLocale<T>(all: Readonly<Record<string, T>>, locale: string): T | undefined {
  const key = Object.keys(all).find((code) => plain(code) === plain(locale))
  return key === undefined ? undefined : all[key]
}

/** Says a word in the first of these languages that is known. `de-AT` and `de_AT` also find `de`. What has no translation is in English. */
export function emailWords({ config: { i18n } }: Payload, ...wanted: (string | undefined)[]): (word: EmailWord) => string {
  const locale = wanted.find(Boolean) ?? i18n?.fallbackLanguage
  const translations = (i18n?.translations ?? {}) as Readonly<Record<string, { payloadForms?: Readonly<Record<string, unknown>> } | undefined>>
  return (word) => {
    for (const code of [...localesFor(locale), 'en']) {
      const own = forLocale(translations, code)?.payloadForms
      const found = (isRecord(own) && Object.hasOwn(own, word) ? own[word] : undefined) ?? forLocale<Record<EmailWord, string>>(WORDS, code)?.[word]
      if (typeof found === 'string' && found) return found
    }
    return word
  }
}
