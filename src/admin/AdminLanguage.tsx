import { useTranslation } from '@payloadcms/ui'
import { useMemo, type ReactNode } from 'react'
import { Language, type Texts, type Translations } from '../builder/translate.js'

/** Everything inside is in the language someone chose in Payload, with what the site says differently. */
export function AdminLanguage({ translations, children }: { /** Before those of the Payload config. */ translations?: Translations; children: ReactNode }) {
  const { i18n: { language, translations: all } } = useTranslation()
  // `i18n.translations` of the Payload config. Payload passes on only the language in use.
  const { payloadForms } = all as { payloadForms?: Texts }
  const site = useMemo(() => payloadForms && { [language]: payloadForms }, [language, payloadForms])
  return <Language language={language} translations={[translations, site]}>{children}</Language>
}
