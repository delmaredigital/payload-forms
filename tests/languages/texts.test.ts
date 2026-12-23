import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Dictionary, Plural } from '../../src/builder/translate.js'
import { de } from '../../src/builder/languages/de.js'
import { es } from '../../src/builder/languages/es.js'
import { fr } from '../../src/builder/languages/fr.js'
import { templates, themes } from '../../src/templates/index.js'
import { filesIn, sentences, src, textsUsed, untranslated } from './source.js'

const dictionaries = Object.entries({ de, es, fr } satisfies Record<string, Dictionary>)
const screens = filesIn('builder', 'admin', 'extend')

const used = textsUsed([...screens, ...filesIn('server')])
// The builder shows these too. They are kept where sites without a builder can use them.
for (const { name, description, category } of templates) for (const text of [name, description, category]) used.set(text, 'templates')
for (const { name } of themes) used.set(name, 'themes')

/** Put together from pieces in the core and the server, so no one place there says them. The test with broken forms goes through them. */
const PIECES = /^\{part\} |^(choices|parts)\b|^min|^write a |^The (welcome|thank-you) page is |^The (background|text|accent) color |^There is no question type|^(Follow-up \{number\}|\{name\}|The extension "\{name\}" (can’t|couldn’t).*): |^Choose (a picture|at least one question)|^Add the address of the video|^Follow-up \{number\} |^What \{names\}/
/** The names that take the place of `{part}`. */
const PARTS = /^(A page|A question|[Tt]he [\w -]+|[a-z]+([A-Z]\w+)?)$/
/** In the source, but not for these screens. */
const ELSEWHERE = [
  // What visitors read, what an import says to the developer who runs it, what a model is told, and what is only logged.
  /^(core\/messages|server\/(importForm|drafts|together))\.ts/,
]
const shape = (text: string) => text.replace(/\{\w+\}/g, '{}')
const holes = (text: string) => [...new Set(text.match(/\{\{?\w+\}?\}/g))].sort()
const forms = (text: string | Plural) => (typeof text === 'string' ? [text] : Object.values(text))

describe.each(dictionaries)('the dictionary %s', (language, { texts, messages }) => {
  it('has every text that the screens use, and no other', () => {
    expect([...used].filter(([text]) => !Object.hasOwn(texts, text) && !Object.hasOwn(messages, text)).map(([text, where]) => `${where}: ${text}`)).toEqual([])
    expect(Object.keys(texts).filter((text) => !used.has(text))).toEqual([])
    expect(Object.keys(texts).filter((text) => Object.hasOwn(messages, text))).toEqual([])
  })

  it('has every message that the core and the server can send, and no other', () => {
    const said = [...sentences(filesIn('core', 'server'))].filter(([, where]) => !ELSEWHERE.some((one) => one.test(where)))
    const known = new Set(Object.keys(messages).map(shape))
    const pieces = (text: string) => /^(\{\}|the \{\}) \{\}\.$|^The (picture|logo|\{\}) (\{\}|is not valid|color must look like #1f6feb)\.$|^write a \{\}\.$|^\{\} (is broken|says for whom|says when it happens)/.test(text)
    expect(said.filter(([text]) => !known.has(text) && !pieces(text)).map(([text, where]) => `${where}: ${text}`)).toEqual([])
    const all = new Set(said.map(([text]) => text))
    expect(Object.keys(messages).filter((text) => !all.has(shape(text)) && !PIECES.test(text) && !PARTS.test(text) && text !== 'Check your connection.')).toEqual([])
  })

  it('fills the same places', () => {
    for (const [text, translation] of Object.entries({ ...texts, ...messages })) for (const form of forms(translation)) expect([text, holes(form)]).toEqual([text, holes(text)])
  })

  it('has each form of a plural that the language needs', () => {
    const { pluralCategories } = new Intl.PluralRules(language).resolvedOptions()
    for (const translation of Object.values(texts)) if (typeof translation === 'object') {
      // `many` is for a million and more, where `other` does.
      expect(Object.keys(translation).sort()).toEqual(pluralCategories.filter((category) => category !== 'many').sort())
    }
  })

  it('uses the quotes and spaces of the language', () => {
    for (const translation of [...Object.values(texts), ...Object.values(messages)]) for (const form of forms(translation)) {
      expect(form).not.toMatch(/['"]|\.\.\.|^\s|\s$/)
      if (language === 'de') expect(form).not.toMatch(/[«»”]|\p{L}…/u)
      if (language !== 'de') expect(form).not.toMatch(/[„“”]/)
      if (language === 'fr') expect(form).not.toMatch(/[^\u00a0]»|«[^\u00a0]|\p{L} ?[;!?]| :/u)
    }
  })
})

describe('the screens', () => {
  it('show no English that can’t be translated', () => {
    // Letters that show a font, and a message of `request.ts` that is translated where it is shown.
    const fine = ['builder/Design.tsx: Aa', 'admin/request.ts: Check your connection.']
    expect(screens.filter((file) => !file.endsWith('translate.tsx')).flatMap((file) => untranslated(file)).filter((one) => !fine.includes(one))).toEqual([])
  })

  it.each([
    ['text in an element', '<p>Add a stage</p>'],
    ['a word next to a value', '<p>{count} left</p>'],
    ['a label', '<Row label="Note" />'],
    ['a label for screen readers', '<button aria-label="close it" />'],
    ['a label with a value', '<IconButton label={`Remove ${name}`} />'],
    ['one side of a choice', '<p>{open ? t(\'Close\') : \'Open it\'}</p>'],
    ['a text that comes later', '<p>{(() => { const text = \'Nothing here yet.\'; return text })()}</p>'],
    ['words between values', '<p>{`${read} of ${total}`}</p>'],
    ['an option', '<Select options={[{ value: \'a\', label: \'Always\' }]} />'],
  ])('would be caught with %s', (_, code) => {
    expect(untranslated(join(src, 'builder/New.tsx'), `export const New = () => ${code}`)).toHaveLength(1)
  })

  it('are not caught for what isn’t English', () => {
    expect(untranslated(join(src, 'builder/New.tsx'), 'export const New = () => <div className="pfb-panel is open" style={{ color: \'var(--mut)\' }} role="group">{t(\'Fine\')} · {name === \'Not shown\' && <Icon name="up" />}</div>')).toEqual([])
  })
})

describe('what visitors download', () => {
  /** Every file that a part of the plugin pulls in, also later. */
  const reached = (part: string, start: (file: string) => boolean = () => true) => {
    const seen = new Set<string>()
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const [, clause, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?:([^'"]*?)\s+from\s+)?['"](\.[^'"]+)['"]/gms)) {
        if (clause?.startsWith('type ')) continue
        const target = join(file, '..', from!.replace(/\.js$/, ''))
        visit([`${target}.ts`, `${target}.tsx`].find((path) => { try { return readFileSync(path) } catch { return false } })!)
      }
    }
    filesIn(part).filter(start).forEach(visit)
    return [...seen].map((file) => relative(src, file))
  }
  it('has none of the builder’s texts', () => {
    expect(reached('react').filter((file) => file.startsWith('builder/'))).toEqual([])
    expect(reached('puck').filter((file) => /^(builder|admin)\//.test(file))).toEqual([])
  })
  it('and the builder loads a language only when someone uses it', () => {
    expect([...reached('builder', (file) => !file.includes('languages')), ...reached('admin'), ...reached('extend')].filter((file) => file.startsWith('builder/languages'))).toEqual([])
  })
})
