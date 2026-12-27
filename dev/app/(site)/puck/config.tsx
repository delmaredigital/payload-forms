'use client'

import type { Config } from '@puckeditor/core'
import { de } from '@delmaredigital/payload-forms/languages/de'
import { createFormBlock } from '@delmaredigital/payload-forms/puck'

const german = createFormBlock({
  locale: 'de', languages: { de }, label: 'Formular',
  editorTexts: {
    form: 'Formular', choose: 'Formular auswählen', untitled: 'Formular ohne Namen', none: 'Keine veröffentlichten Formulare gefunden.', loadFailed: 'Die Formulare konnten nicht geladen werden. Bitte noch einmal suchen.',
    empty: 'Bitte in den Einstellungen dieses Blocks ein Formular auswählen.', unavailable: 'Dieses Formular ist nicht veröffentlicht oder nimmt gerade keine Antworten an. Besucher sehen hier einen kurzen Hinweis.',
  },
})

/** `/puck/edit?lang=de` has the block in German. */
export const configFor = (lang: string | null): Config => ({
  components: {
    Form: lang === 'de' ? german : createFormBlock(),
    Heading: { fields: { text: { type: 'text' } }, defaultProps: { text: 'A page made with Puck' }, render: ({ text }) => <h1 style={{ padding: 32, margin: 0 }}>{text}</h1> },
  },
})
