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
  de: { Yes: 'Ja', No: 'Nein', 'Place confirmed': 'Platz bestätigt', 'On the waiting list': 'Auf der Warteliste', 'Place canceled': 'Platz storniert', 'Place reserved until paid': 'Platz bis zur Zahlung reserviert' },
  es: { Yes: 'Sí', No: 'No', 'Place confirmed': 'Plaza confirmada', 'On the waiting list': 'En la lista de espera', 'Place canceled': 'Plaza cancelada', 'Place reserved until paid': 'Plaza reservada hasta el pago' },
  fr: { Yes: 'Oui', No: 'Non', 'Place confirmed': 'Place confirmée', 'On the waiting list': 'Sur la liste d’attente', 'Place canceled': 'Place annulée', 'Place reserved until paid': 'Place réservée jusqu’au paiement' },
  it: { Yes: 'Sì', No: 'No', 'Place confirmed': 'Posto confermato', 'On the waiting list': 'In lista d’attesa', 'Place canceled': 'Posto annullato', 'Place reserved until paid': 'Posto riservato fino al pagamento' },
  nl: { Yes: 'Ja', No: 'Nee', 'Place confirmed': 'Plaats bevestigd', 'On the waiting list': 'Op de wachtlijst', 'Place canceled': 'Plaats geannuleerd', 'Place reserved until paid': 'Plaats gereserveerd tot de betaling' },
  pt: { Yes: 'Sim', No: 'Não', 'Place confirmed': 'Lugar confirmado', 'On the waiting list': 'Na lista de espera', 'Place canceled': 'Lugar cancelado', 'Place reserved until paid': 'Lugar reservado até o pagamento' },
} satisfies Record<string, Record<string, string>>
export type EmailWord = keyof (typeof WORDS)['de']

/** Payload writes `zhTw` for a language, and sites `zh-TW` or `zh_TW` for a locale. */
const plain = (code: string) => code.toLowerCase().replace(/[-_]/g, '')
function forLocale<T>(all: Readonly<Record<string, T>>, locale: string): T | undefined {
  const key = Object.keys(all).find((code) => plain(code) === plain(locale))
  return key === undefined ? undefined : all[key]
}

/** Says a word in the first of these languages that is given, or else in the site's fallback for its admin panel. `de-AT` and `de_AT` also find `de`. A language without the word gets it in English, not in the next of them. */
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
