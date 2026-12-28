import { priceOf } from './offers.js'
import { sourcedQuestions } from './places.js'
import type { Answers, Choice, FormDefinition, LocalizedText } from './types.js'
import { isRecord, languageIn, own, resolveText } from './util.js'

/*
 * What people picked from a collection of the site. The form doesn't keep these
 * choices, and a course can get another name later, or go. So each response
 * keeps what it was when they sent it.
 */

/** One choice that someone picked from a collection, as it was then. */
export interface ChosenChoice {
  /** In every language it had. */
  label: LocalizedText
  /** What it stands for, ready for a relationship: `{ relationTo: 'courses', value: 7 }`. */
  document: { relationTo: string; value: number | string }
  /** For sources with several choices per document: which one, by the id the source gave it. */
  choice?: number | string
  /** What it cost, if the form calculated with it. */
  price?: number
}
/** By question id, then by the id of the choice. */
export type Chosen = Record<string, Record<string, ChosenChoice>>

/** The text of a choice as the visitor saw it. */
export interface ShownChoice { label: string; /** The language of that text, when the choice has several. Without it, any of them counts. */ language?: string; /** What it cost, if the form calculates with it. */ price?: number }
/** The choices as the visitor saw them, by question id and the id of the choice. */
export type Shown = Record<string, Record<string, ShownChoice>>

/** What this answer picked, by id. */
export const picksIn = (answer: unknown): string[] => [answer].flat().filter((pick) => typeof pick === 'string')

/** Whether a choice is still called what the visitor saw, in the language they saw it in. */
export const isLabel = (now: LocalizedText, { label, language }: ShownChoice): boolean =>
  (typeof now === 'string' ? now === label : language === undefined ? Object.values(now).includes(label) : own(now, language) === label)
const priced = (price: number | undefined) => (price === undefined ? {} : { price })
/** Whether a choice is still what the visitor saw: called the same, for the same price. */
export const isSame = (definition: FormDefinition, question: string, pick: string, now: LocalizedText, saw: ShownChoice): boolean =>
  isLabel(now, saw) && priceOf(definition, question, pick) === saw.price
/** What a visitor with these languages sees. */
export function seeLabel(label: LocalizedText, locale?: string, fallback?: string): ShownChoice {
  const language = typeof label === 'string' ? undefined : languageIn(label, locale, fallback)
  return { label: resolveText(label, locale, fallback), ...(language !== undefined && { language }) }
}

const choicesOf = ({ settings }: { settings?: Record<string, unknown> }) => (Array.isArray(settings?.choices) ? settings.choices as Choice[] : [])

/** The form as whoever sent this response saw it, as far as its answers go: with the choices they picked. */
export function withChosen(definition: FormDefinition, chosen: unknown): FormDefinition {
  if (!sourcedQuestions(definition).length) return definition
  return { ...definition, pages: definition.pages.map((page) => ({ ...page, questions: page.questions.map((question) => {
    if (question.settings?.choicesFrom === undefined) return question
    const picked = isRecord(chosen) ? own(chosen, question.id) : undefined
    const choices = Object.entries(isRecord(picked) ? picked : {}).flatMap(([id, one]) => (isRecord(one) ? [{ id, label: one.label as LocalizedText }] : []))
    return { ...question, settings: { ...question.settings, choices } }
  }) })) }
}

/**
 * What the visitor saw of the choices they picked from a collection. What is in `before` stays, because they have seen
 * nothing else yet. Everything else is what `see` says now.
 */
export function shownIn(definition: FormDefinition, answers: Answers, before: unknown, see: (label: LocalizedText) => ShownChoice): Shown | undefined {
  const shown = sourcedQuestions(definition).flatMap((question) => {
    const offered = new Map(choicesOf(question).map(({ id, label }) => [id, label]))
    const known = isRecord(before) ? own(before, question.id) : undefined
    const seen = picksIn(own(answers, question.id)).flatMap((pick) => {
      const kept = isRecord(known) ? own(known, pick) : undefined
      const now = offered.get(pick)
      return isShown(kept) ? [[pick, kept] as const] : now === undefined ? [] : [[pick, { ...see(now), ...priced(priceOf(definition, question.id, pick)) }] as const]
    })
    return seen.length ? [[question.id, Object.fromEntries(seen)] as const] : []
  })
  return shown.length ? Object.fromEntries(shown) : undefined
}
export const isShown = (value: unknown): value is ShownChoice => isRecord(value) && typeof value.label === 'string' && ['string', 'undefined'].includes(typeof value.language) && ['number', 'undefined'].includes(typeof value.price)

/**
 * What changed about their picks since they saw them, by question id. `left` is what they still can have of an answer
 * with a choice that is gone, if anything.
 */
export function movedIn(definition: FormDefinition, answers: Answers, shown: Shown = {}): Map<string, { code: 'choiceGone'; left?: unknown } | { code: 'choiceChanged' }> {
  const moved: ReturnType<typeof movedIn> = new Map()
  for (const question of sourcedQuestions(definition)) {
    const answer = own(answers, question.id)
    const offered = new Map(choicesOf(question).map(({ id, label }) => [id, label]))
    const picks = picksIn(answer)
    const left = picks.filter((id) => offered.has(id))
    const seen = own(shown, question.id) ?? {}
    if (left.length < picks.length) moved.set(question.id, { code: 'choiceGone', ...(Array.isArray(answer) && left.length && { left }) })
    else if (left.some((id) => { const saw = own(seen, id); return saw && !isSame(definition, question.id, id, offered.get(id)!, saw) })) moved.set(question.id, { code: 'choiceChanged' })
  }
  return moved
}
