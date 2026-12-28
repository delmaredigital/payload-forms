import { isShown, picksIn, poolOf, sourcedQuestions, type AnswerError, type Answers, type Choice, type Chosen, type Evaluation, type FormDefinition, type QuestionTypes } from '../core/index.js'
import { isSame } from '../core/chosen.js'
import { priceOf } from '../core/offers.js'
import { isId, isRecord, own } from '../core/util.js'
import { offersIn } from './sources.js'

/*
 * What a visitor picked from a collection, compared with what is on offer now.
 * Nobody signs up for something that has become something else since they saw it.
 */

/** Picks that aren't on offer, by question. Only of questions the visitor was asked. */
export function goneIn(definition: FormDefinition, { questions }: Pick<Evaluation, 'questions'>, input: unknown, types: QuestionTypes): Record<string, AnswerError> | undefined {
  const offered = offersIn(definition)?.picks
  const gone = sourcedQuestions(definition).filter(({ id, type }) => questions.has(id) && ['choice', 'choices'].includes(types.get(type)?.kind ?? '')
    && picksIn(isRecord(input) ? own(input, id) : undefined).some((pick) => isId(pick) && !offered?.has(poolOf(id, pick))))
  return gone.length ? Object.fromEntries(gone.map(({ id }) => [id, { code: 'choiceGone' }])) : undefined
}

export interface Picked { chosen: Chosen; /** The places of each pick, by `question:choice`. */ picks: Record<string, string[]> }
/**
 * What these answers picked, in the server's own words. `shown` is what the browser says the visitor saw. When it
 * isn't what a choice is called or costs now, in the language they saw, they have to look again.
 */
export function pickedIn(definition: FormDefinition, answers: Answers, shown: unknown): Picked | { changed: Record<string, AnswerError> } | 'badRequest' {
  const offered = offersIn(definition)?.picks
  const [chosen, picks, changed]: [Chosen, Record<string, string[]>, Record<string, AnswerError>] = [{}, {}, {}]
  for (const { id, settings } of sourcedQuestions(definition)) {
    const labels = new Map((settings as { choices?: Choice[] }).choices?.map((choice) => [choice.id, choice.label]))
    const said = isRecord(shown) ? own(shown, id) : undefined
    for (const pick of picksIn(own(answers, id))) {
      const [label, offer] = [labels.get(pick), offered?.get(poolOf(id, pick))]
      if (label === undefined || !offer) { changed[id] = { code: 'choiceGone' }; break }
      const one = isRecord(said) ? own(said, pick) : undefined
      if (!isShown(one)) return 'badRequest'
      if (!isSame(definition, id, pick, label, one)) changed[id] = { code: 'choiceChanged' }
      const { pools, document, choice } = offer
      const price = priceOf(definition, id, pick)
      picks[poolOf(id, pick)] = pools
      chosen[id] = { ...chosen[id], [pick]: { label, document, ...(choice !== undefined && { choice }), ...(price !== undefined && { price }) } }
    }
  }
  return Object.keys(changed).length ? { changed } : { chosen, picks }
}
