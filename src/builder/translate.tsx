import { createContext, createElement, Fragment, Suspense, use, useContext, useMemo, type ReactNode } from 'react'
import { localesFor, localeTag } from '../core/util.js'

/*
 * The builder, the inbox and the insights in the language of the person who
 * uses them. The English in the code is the key, so a text nobody translated
 * shows in English. What visitors read is somewhere else: `src/languages`.
 */

/** One text for each plural category a language has. `Intl.PluralRules` picks one by the value `count`. */
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }
/** Translations by the English text. For a plural, that is its `other`. */
export type Texts = Readonly<Record<string, string | Plural>>
/** Texts by language: `{ de: { 'Add a stage': 'Phase hinzufügen' } }`. */
export type Translations = Readonly<Record<string, Texts>>
/** What comes with the plugin for one language. */
export interface Dictionary {
  /** What the screens say. */
  texts: Texts
  /** What the core and the server say. It arrives as a finished English sentence, and is recognized by its key. */
  messages: Texts
}

/** Loaded only for those who use them. */
const LANGUAGES: Readonly<Record<string, () => Promise<Dictionary>>> = {
  de: () => import('./languages/de.js').then(({ de }) => de),
  es: () => import('./languages/es.js').then(({ es }) => es),
  fr: () => import('./languages/fr.js').then(({ fr }) => fr),
}

type Values = Readonly<Record<string, string | number>>
export interface Translate {
  /** `t('Remove {name}', { name })`, or `t({ one: '{count} day', other: '{count} days' }, { count })`. Always a whole sentence: other languages have another order. */
  (text: string | Plural, values?: Values): string
  /** The same with elements in it, such as a link or a number in bold. */
  rich: (text: string | Plural, values: Readonly<Record<string, ReactNode>>) => ReactNode
  /** For a finished English message from the core, the server or an extension. What it doesn't know stays as it is. */
  message: (text: string) => string
  language: string
  /** For dates and numbers. Undefined for the browser's own. */
  locale: string | undefined
  /** The same, with other translations before these. */
  with: (translations: Translations | undefined) => Translate
}

/** Marks a text that is translated later, where it is shown. */
export const mark = <Text extends string>(text: Text): Text => text

const HOLE = /\{(\w+)\}/g
/** The texts for a language. `de-AT` and `de_AT` also find `de`. */
const textsFor = <T,>(all: Readonly<Record<string, T>> | undefined, language: string): T | undefined => {
  for (const code of [language, ...localesFor(language)]) if (all && Object.hasOwn(all, code)) return all[code]
}

/** The browser knows how people write dates where they are, such as in Austria. Payload only knows that it's German. */
function localeOf(language: string): string | undefined {
  // Payload writes `zhTw`.
  const code = localeTag(language.replace(/^([a-z]{2})([A-Z])/, '$1-$2'))
  const here = new Intl.DateTimeFormat().resolvedOptions().locale
  return here.split('-')[0] === code ? here : code
}

/** Values of these names can only be numbers, so that a sentence can't be taken for another one. */
const NUMBERS = new Set(['count', 'number', 'min', 'max', 'version'])
/** Values of these names are English of our own. A message is only translated if they can be too. */
const OURS = new Set(['part', 'problem'])
interface Pattern { key: string; names: string[]; /** Up to a space, for several messages in a row. */ first: RegExp; whole: RegExp }
function patternOf(key: string): Pattern {
  const names: string[] = []
  const source = key.split(/(\{\w+\})/).map((piece) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1]
    if (!name) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    names.push(name)
    return NUMBERS.has(name) ? '(-?\\d+)' : '(.+?)'
  }).join('')
  return { key, names, first: new RegExp(`^${source}(?= |$)`, 's'), whole: new RegExp(`^${source}$`, 's') }
}

/** `layers` are other people's translations, the most important first. */
export function createT(language = 'en', layers: readonly (Translations | undefined)[] = [], dictionary?: Dictionary): Translate {
  const locale = localeOf(language)
  const own = layers.map((layer) => textsFor(layer, language)).filter((texts) => texts !== undefined)
  const all = [...own, ...(dictionary ? [dictionary.texts, dictionary.messages] : [])]
  const find = (key: string) => { for (const texts of all) if (Object.hasOwn(texts, key)) return texts[key] }
  const show = (value: string | number) => (typeof value === 'number' ? value.toLocaleString(locale) : value)
  const wording = (text: string | Plural, count: unknown): string => {
    const english = typeof text === 'string' ? text : text.other
    const found = find(english)
    const [words, spoken] = found === undefined ? [text, 'en'] : [found, locale]
    return typeof words === 'string' ? words : (typeof count === 'number' && words[new Intl.PluralRules(spoken).select(count)]) || words.other
  }
  // In one go, so that nothing in a value is taken for another place to fill.
  const t = (text: string | Plural, values: Values = {}) =>
    wording(text, values.count).replace(HOLE, (hole, name: string) => (Object.hasOwn(values, name) ? show(values[name]!) : hole))

  let patterns: Pattern[] | undefined
  // What the screens say themselves is no message, also where a site says it differently.
  const allPatterns = () => (patterns ??= [...new Set([...own, dictionary?.messages ?? {}].flatMap((texts) => Object.keys(texts)))].filter((key) => !dictionary || !Object.hasOwn(dictionary.texts, key)).map(patternOf)
    // The one that says the most by itself is the most likely to be meant.
    .sort((a, b) => b.key.replace(HOLE, '').length - a.key.replace(HOLE, '').length))
  const fillFrom = ({ key, names }: Pattern, match: RegExpExecArray): string | undefined => {
    const values: Record<string, string | number> = {}
    for (const [index, name] of names.entries()) {
      const value = match[index + 1]!
      const translated = OURS.has(name) ? read(value) : NUMBERS.has(name) ? Number(value) : value
      if (translated === undefined) return
      values[name] = translated
    }
    return t(key, values)
  }
  /** The server puts several messages in a row. Half of them in another language would be worse than none. */
  const read = (text: string): string | undefined => {
    for (const pattern of allPatterns()) {
      const first = pattern.first.exec(text)
      const said = first ? fillFrom(pattern, first) : undefined
      if (said !== undefined) {
        if (first![0].length === text.length) return said
        const rest = read(text.slice(first![0].length + 1))
        if (rest !== undefined) return `${said} ${rest}`
      }
      const whole = pattern.whole.exec(text)
      const meant = whole && fillFrom(pattern, whole)
      if (meant) return meant
    }
  }

  const translate: Translate = Object.assign(t, {
    language, locale,
    rich: (text: string | Plural, values: Readonly<Record<string, ReactNode>>) =>
      createElement(Fragment, null, ...wording(text, values.count).split(/(\{\w+\})/).map((piece) => {
        const name = /^\{(\w+)\}$/.exec(piece)?.[1]
        const value = name !== undefined && Object.hasOwn(values, name) ? values[name] : piece
        return typeof value === 'number' ? show(value) : value
      })),
    message: (text: string) => read(text) ?? text,
    with: (translations: Translations | undefined) => (translations ? createT(language, [translations, ...layers], dictionary) : translate),
  })
  return translate
}

const loaded = new Map<string, Promise<Dictionary | undefined>>()
/** Undefined when there is nothing to load. Without its file, such as after an update of the site, English is still there. */
function load(language: string) {
  const start = textsFor(LANGUAGES, language)
  if (start && !loaded.has(language)) loaded.set(language, start().catch(() => undefined))
  return loaded.get(language)
}

export const TranslateContext = createContext(createT())
/** Translates the texts of a component: `const t = useT()`, then `t('Add a stage')`. */
export const useT = () => useContext(TranslateContext)

function Translated({ language, layers, children }: { language: string; layers: readonly (Translations | undefined)[]; children: ReactNode }) {
  const loading = load(language)
  const dictionary = loading && use(loading)
  // By what is in it: the list itself can be a new one each time.
  const t = useMemo(() => createT(language, layers, dictionary), [language, dictionary, ...layers])
  return <TranslateContext value={t}>{children}</TranslateContext>
}
/** Everything inside speaks this language. It waits for the texts, so nobody sees English first. */
export const Language = ({ language, translations = [], children }: { language: string; /** Of the site, the most important first. */ translations?: readonly (Translations | undefined)[]; children: ReactNode }) =>
  <Suspense fallback={null}><Translated language={language} layers={translations}>{children}</Translated></Suspense>
