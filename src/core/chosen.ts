import { sourcedQuestions } from './places.js'
import type { Answers, Choice, FormDefinition, LocalizedText } from './types.js'
import { isRecord, own } from './util.js'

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
}
/** By question id, then by the id of the choice. */
export type Chosen = Record<string, Record<string, ChosenChoice>>

/** The choices as the visitor saw them, by question id and the id of the choice. */
export type Shown = Record<string, Record<string, { label: string }>>

/** What this answer picked, by id. */
export const picksIn = (answer: unknown): string[] => [answer].flat().filter((pick) => typeof pick === 'string')

/** Whether a text is this label, in any of its languages. */
export const isLabel = (label: LocalizedText, text: string): boolean => (typeof label === 'string' ? [label] : Object.values(label)).includes(text)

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

/** What to send as `shown`: the text of each choice that was picked from a collection. */
export function shownIn(definition: FormDefinition, answers: Answers, read: (label: LocalizedText) => string): Shown | undefined {
  const shown = sourcedQuestions(definition).flatMap((question) => {
    const picks = picksIn(own(answers, question.id))
    const seen = choicesOf(question).filter(({ id }) => picks.includes(id)).map(({ id, label }) => [id, { label: read(label) }] as const)
    return seen.length ? [[question.id, Object.fromEntries(seen)] as const] : []
  })
  return shown.length ? Object.fromEntries(shown) : undefined
}

/**
 * For someone who has the form open while its choices change. What they picked and can't have anymore is taken out of
 * their answers, and nothing else. `moved` says what happened, by question id.
 */
export function followChoices(before: FormDefinition, now: FormDefinition, answers: Answers, read: (label: LocalizedText) => string): { answers: Answers; moved: Record<string, 'choiceGone' | 'choiceChanged'> } {
  const old = new Map(sourcedQuestions(before).map((question) => [question.id, choicesOf(question)]))
  const next = { ...answers }
  const moved: Record<string, 'choiceGone' | 'choiceChanged'> = {}
  for (const question of sourcedQuestions(now)) {
    const answer = own(answers, question.id)
    const offered = new Map(choicesOf(question).map(({ id, label }) => [id, label]))
    const picks = picksIn(answer)
    const left = picks.filter((id) => offered.has(id))
    if (left.length < picks.length) {
      moved[question.id] = 'choiceGone'
      if (Array.isArray(answer) && left.length) next[question.id] = left
      else delete next[question.id]
    } else if (left.some((id) => { const was = old.get(question.id)?.find((choice) => choice.id === id); return was && !isLabel(offered.get(id)!, read(was.label)) })) moved[question.id] = 'choiceChanged'
  }
  return { answers: next, moved }
}
