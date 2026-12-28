import type { AnswerKind, Answers, Choice, FormDefinition, Question, QuestionType, QuestionTypes } from './types.js'
import { isRecord, own } from './util.js'

/*
 * Answers that come with a link, such as `/register?course=bread`, or from the
 * page that shows the form. Only a question that has a name for it takes one.
 */

/** Never a consent box: nobody can agree by opening a link. */
const KINDS: ReadonlySet<AnswerKind> = new Set(['text', 'number', 'date', 'choice', 'choices'])
export const canLink = (type: Pick<QuestionType, 'kind' | 'compute'> | undefined): boolean => type !== undefined && KINDS.has(type.kind) && !type.compute
export const isLinkName = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$/i.test(value) && !(value in {})

export const linkedQuestions = (definition: FormDefinition): (Question & { link: string })[] =>
  definition.pages.flatMap(({ questions }) => questions.filter((question): question is Question & { link: string } => question.link !== undefined))

/** By id or by label, in any language, so a link can be written by hand. */
function findChoice(settings: Record<string, unknown> | undefined, text: string): string | undefined {
  const wanted = text.trim().toLowerCase()
  const choices = Array.isArray(settings?.choices) ? (settings.choices as Choice[]) : []
  const says = ({ label }: Choice) => (typeof label === 'string' ? [label] : Object.values(label)).some((one) => one.trim().toLowerCase() === wanted)
  return (choices.find(({ id }) => id.toLowerCase() === wanted) ?? choices.find(says))?.id
}

function read(kind: AnswerKind, given: string[], settings: Record<string, unknown> | undefined): unknown {
  const [first = ''] = given
  if (kind === 'number') return first.trim() ? Number(first) : undefined
  if (kind === 'choice') return findChoice(settings, first)
  if (kind !== 'choices') return first
  // Several can be given one by one, or as a list. A label may have a comma of its own.
  const found = given.flatMap((one) => { const whole = findChoice(settings, one); return whole ? [whole] : one.split(',').map((part) => findChoice(settings, part)) })
  return [...new Set(found.filter((id) => id !== undefined))]
}

/** What comes with a link or from the page, by the names of the questions. */
export type Given = Record<string, unknown>

/** The names this form listens to. Everything else in the address belongs to the page. */
export function givenIn(definition: FormDefinition, search: string): Given {
  const params = new URLSearchParams(search)
  return Object.fromEntries(linkedQuestions(definition).filter(({ link }) => params.has(link)).map(({ link }) => [link, params.getAll(link)]))
}

/** As answers, by question id. Whatever a visitor couldn't have answered is left out. */
export function answersFrom(definition: FormDefinition, types: QuestionTypes, given: Given): Answers {
  return Object.fromEntries(linkedQuestions(definition).flatMap((question) => {
    const type = types.get(question.type)
    const raw = own(given, question.link)
    if (!type || !canLink(type) || raw === undefined || raw === null) return []
    const texts = (Array.isArray(raw) ? raw : [raw]).filter((one) => typeof one === 'string' || typeof one === 'number').map(String)
    const value = read(type.kind, texts, question.settings)
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) return []
    return 'value' in type.parse(value, question.settings ?? {}) ? [[question.id, value]] : []
  }))
}

/**
 * Questions for which the link names a choice that the collection doesn't offer (anymore), such as a course that is
 * over. For a hidden question, the visitor could never tell.
 */
export function goneFromLink(definition: FormDefinition, types: QuestionTypes, given: Given): Set<string> {
  const gone = linkedQuestions(definition).filter(({ type: name, link, settings }) => {
    const kind = types.get(name)?.kind
    if (settings?.choicesFrom === undefined || (kind !== 'choice' && kind !== 'choices')) return false
    const texts = [own(given, link)].flat().filter((one) => typeof one === 'string' || typeof one === 'number').map(String).filter((one) => one.trim())
    const missing = (text: string) => findChoice(settings, text) === undefined
    return kind === 'choice' ? texts.slice(0, 1).some(missing) : texts.some((text) => missing(text) && text.split(',').some((part) => part.trim() && missing(part)))
  })
  return new Set(gone.map(({ id }) => id))
}

/** The part of an address that fills in these answers. Empty ones are left out. */
export const linkWith = (given: Given): string =>
  new URLSearchParams(Object.entries(given).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).filter((one) => one !== undefined && one !== '').map((one) => [name, String(one)]))).toString()

/** Without the answers that only a link may give, for when there is a new one. */
export function withoutHidden(definition: FormDefinition, answers: unknown): Answers {
  if (!isRecord(answers)) return {}
  const hidden = new Set(definition.pages.flatMap(({ questions }) => questions.filter((question) => question.hidden).map(({ id }) => id)))
  return Object.fromEntries(Object.entries(answers).filter(([id]) => !hidden.has(id)))
}
