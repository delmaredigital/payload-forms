import { CALCULATION, type CalculationPart, type CalculationSettings } from './calculation.js'
import type { Choice, FormDefinition, LocalizedText, Question } from './types.js'
import { own } from './util.js'

/*
 * The choices and prices that come from a collection, put into the form. The
 * form keeps neither: what a course costs belongs to the course. A calculation
 * gets the prices as the values of its part, as if someone had typed them, so
 * everything after this works the same for both.
 */

/** One choice that a source offers, with what it costs. */
export interface Offered { id: string; label: LocalizedText; price?: number }

const partsOf = ({ type, settings }: Question): CalculationPart[] => (type === CALCULATION && Array.isArray((settings as CalculationSettings | undefined)?.parts) ? (settings as CalculationSettings).parts! : [])
/** The questions whose choices count in a calculation. */
export const calculatedIn = ({ pages }: Pick<FormDefinition, 'pages'>): Set<string> => new Set(pages.flatMap(({ questions }) => questions.flatMap((question) => partsOf(question).map((part) => part.question))))

/**
 * Undefined from `offered` means that nobody knows (yet), and leaves the question as it is. A choice without a price
 * is left out where the form calculates with it: it would cost nothing.
 */
export function fillOffers(definition: FormDefinition, offered: (source: string) => readonly Offered[] | undefined): FormDefinition {
  const calculated = calculatedIn(definition)
  const found = new Map<string, readonly Offered[]>()
  for (const { questions } of definition.pages) for (const { id, settings } of questions) {
    const all = typeof settings?.choicesFrom === 'string' ? offered(settings.choicesFrom) : undefined
    if (all) found.set(id, calculated.has(id) ? all.filter(({ price }) => price !== undefined) : all)
  }
  if (!found.size) return definition
  return { ...definition, pages: definition.pages.map((page) => ({ ...page, questions: page.questions.map((question) => {
    const choices = found.get(question.id)
    if (choices) return { ...question, settings: { ...question.settings, choices: choices.map(({ id, label }): Choice => ({ id, label })) } }
    const parts = partsOf(question)
    if (!parts.some((part) => found.has(part.question))) return question
    return { ...question, settings: { ...question.settings, parts: parts.map((part) => {
      const priced = found.get(part.question)
      return priced ? { ...part, values: Object.fromEntries(priced.map(({ id, price }) => [id, price!])) } : part
    }) } }
  }) })) }
}

/** What a choice from a collection costs in this form, or undefined when the form doesn't calculate with it. */
export function priceOf({ pages }: Pick<FormDefinition, 'pages'>, question: string, choice: string): number | undefined {
  for (const { questions } of pages) for (const one of questions) for (const part of partsOf(one)) if (part.question === question) return own(part.values ?? {}, choice)
  return undefined
}
