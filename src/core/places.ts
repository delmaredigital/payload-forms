import type { Answers, Choice, FormDefinition, LocalizedText, Question, QuestionTypes } from './types.js'
import { own } from './util.js'

/*
 * How many people can sign up. Everything here only counts: who gets the last
 * place is for the server to decide, one response at a time.
 */

export interface Places {
  /** For the whole form. Without it, only the choices that have places of their own can be full. */
  max?: number
  /** The whole-number question that says how many places one response takes, the sender included. Default: one. */
  countBy?: string
  /** Whoever comes when it's full can still send the form, and waits for a place. */
  waitingList?: boolean
  /** What someone on the waiting list sees instead of the thank-you page. */
  waiting?: { title?: LocalizedText; message?: LocalizedText }
  /** Visitors see how many places are left. */
  showLeft?: boolean
}

/** What one response takes: `amount` places in the form, and as many in each choice it picked. */
export interface PlacesTaken {
  amount: number
  /** See `poolOf`. */
  picks: string[]
}

/** The places of the form itself. */
export const FORM_POOL = 'form'
/** The places of one choice. Ids have no colon. */
export const poolOf = (question: string, choice: string): string => `${question}:${choice}`

/** Everything in a form that can be full, and how many places it has. Empty when nothing can. */
export function placeLimits({ places, pages }: FormDefinition): Map<string, number> {
  const limits = new Map<string, number>()
  if (places?.max !== undefined) limits.set(FORM_POOL, places.max)
  for (const { questions } of pages) {
    for (const { id, settings } of questions) {
      if (!Array.isArray(settings?.choices)) continue
      for (const choice of settings.choices as Choice[]) if (choice.places) limits.set(poolOf(id, choice.id), choice.places.max)
    }
  }
  return limits
}

/** Why a form can't take its choices from a collection. The builder offers to duplicate it then. */
export const NEEDS_COPY = {
  taken: 'People already have a place in this form, or wait for one, so its choices can’t come from a collection anymore. Duplicate the form, then change the copy.',
  elsewhere: 'The places of this form are counted for someone else, so it can’t move. Duplicate the form instead.',
} as const
/** Whether anything in this form can run out. What comes from a collection can get a limit at any time. */
export const canBeFull = (definition: FormDefinition): boolean => placeLimits(definition).size > 0 || sourcedQuestions(definition).length > 0
/** The questions whose choices come from a collection of the site. */
export const sourcedQuestions = ({ pages }: Pick<FormDefinition, 'pages'>): (Question & { settings: { choicesFrom: string } })[] =>
  pages.flatMap(({ questions }) => questions.filter((question): question is Question & { settings: { choicesFrom: string } } => typeof question.settings?.choicesFrom === 'string'))

/** What a response takes, from the answers the server has accepted. Also of choices without a limit: they can get one later. */
export function placesFor(definition: FormDefinition, answers: Answers, types: QuestionTypes): PlacesTaken {
  const { countBy } = definition.places ?? {}
  const count = countBy === undefined ? undefined : own(answers, countBy)
  const picks = definition.pages.flatMap(({ questions }) => questions.flatMap(({ id, type }) => {
    const kind = types.get(type)?.kind
    const answer = own(answers, id)
    const picked = kind === 'choice' ? [answer] : kind === 'choices' && Array.isArray(answer) ? answer : []
    return picked.filter((choice) => typeof choice === 'string').map((choice) => poolOf(id, choice))
  }))
  // The question can be hidden by a rule. Someone who wasn't asked comes alone.
  return { amount: Number.isInteger(count) && (count as number) > 0 ? (count as number) : 1, picks }
}

/** How many places are gone, by pool. */
export function countPlaces(taken: Iterable<PlacesTaken>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { amount, picks } of taken) for (const pool of [FORM_POOL, ...picks]) counts.set(pool, (counts.get(pool) ?? 0) + amount)
  return counts
}

/** How many are left, never below zero: a limit can be lowered after people signed up. */
export const placesLeft = (limits: ReadonlyMap<string, number>, counts: ReadonlyMap<string, number>): Map<string, number> =>
  new Map([...limits].map(([pool, max]) => [pool, Math.max(0, max - (counts.get(pool) ?? 0))]))

/** The pools that don't have enough places for this response. It gets all of its places or none. */
export const tooFullFor = ({ amount, picks }: PlacesTaken, left: ReadonlyMap<string, number>): string[] =>
  [FORM_POOL, ...picks].filter((pool) => (left.get(pool) ?? Infinity) < amount)
