import type { AnswerKind, Answers, Choice, FormDefinition, LocalizedText, Question, QuestionType, QuestionTypes } from './types.js'
import { isRecord, localeTag, own, resolveText } from './util.js'

/*
 * A total that the form works out from earlier answers: a price, or the points
 * of a quiz. The browser shows it and the server works it out again, so nobody
 * can send another one.
 */

export interface CalculationPart {
  /** An earlier question. */
  question: string
  /** What the answer is worth: per unit for numbers and ratings, once for a box that is checked. Default: 1. */
  each?: number
  /** What each choice is worth, by its id. Without a number, nothing. */
  values?: Record<string, number>
  /** An earlier number that this is multiplied by, such as how many people come. Until it is answered: 1. */
  times?: string
}
export interface CalculationSettings {
  parts?: CalculationPart[]
  /** Added in any case. */
  start?: number
  /** How many digits follow the point. Default: 2 for money, otherwise as many as it needs, up to 2. */
  decimals?: number
  /** Shows it as money, such as `USD`. */
  currency?: string
  /** Shown after the number, such as "points". */
  unit?: LocalizedText
}

export const CALCULATION = 'calculation'
export const MAX_PARTS = 50
/** Far below where numbers stop being exact. */
const MAX = 1e12
const SOURCES: ReadonlySet<AnswerKind> = new Set(['number', 'choice', 'choices', 'boolean'])
export const canCalculate = (kind: AnswerKind | undefined): boolean => kind !== undefined && SOURCES.has(kind)

const partsOf = (settings: CalculationSettings | undefined) => (Array.isArray(settings?.parts) ? settings.parts : [])
/** The earlier questions a calculation uses. */
export const sourcesOf = ({ type, settings }: Pick<Question, 'type' | 'settings'>): string[] =>
  (type === CALCULATION ? [...new Set(partsOf(settings).filter(isRecord as unknown as (part: CalculationPart) => boolean).flatMap(({ question, times }) => (times ? [question, times] : [question])))] : [])

const digits = ({ decimals, currency }: CalculationSettings) => {
  if (decimals !== undefined || !currency) return decimals ?? 2
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2 } catch { return 2 }
}
/** Half away from zero, on the number as people write it: 1.005 is 1.01. */
export function round(value: number, places: number): number {
  const [amount, exponent = '0'] = String(Math.abs(value)).split('e')
  const moved = Math.round(Number(`${amount}e${Number(exponent) + places}`))
  const [whole, after = '0'] = String(moved).split('e')
  return (Math.sign(value) * Number(`${whole}e${Number(after) - places}`)) || 0
}

function worth({ question, each = 1, values = {} }: CalculationPart, answers: Answers): number {
  const answer = own(answers, question)
  if (typeof answer === 'number') return answer * each
  if (typeof answer === 'boolean') return answer ? each : 0
  return [answer].flat().reduce<number>((sum, id) => sum + (typeof id === 'string' ? own(values, id) ?? 0 : 0), 0)
}

/** Gets only answers that count: checked ones, to questions the visitor sees. */
export function calculate(settings: CalculationSettings, answers: Answers): number | undefined {
  // What someone hasn't said, or wasn't asked, multiplies by one: they come alone.
  const times = ({ times }: CalculationPart) => { const by = times === undefined ? 1 : own(answers, times); return typeof by === 'number' ? by : 1 }
  // Computers add up 19.99 × 2.5 to a hair less than it is. Fifteen digits are as many as they get right.
  const exact = (value: number) => Number(value.toPrecision(15))
  const total = partsOf(settings).reduce((sum, part) => exact(sum + exact(worth(part, answers) * times(part))), settings.start ?? 0)
  return Number.isFinite(total) && Math.abs(total) <= MAX ? round(total, digits(settings)) : undefined
}

function format(value: number, settings: CalculationSettings, locale?: string): string {
  const { currency, decimals } = settings
  const options: Intl.NumberFormatOptions = { ...(currency ? { style: 'currency', currency } : {}), ...(decimals !== undefined ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : currency ? {} : { maximumFractionDigits: 2 }) }
  const unit = resolveText(settings.unit, locale)
  return `${new Intl.NumberFormat(localeTag(locale), options).format(value)}${unit ? ` ${unit}` : ''}`
}

const amount = (value: unknown) => (typeof value === 'number' && Math.abs(value) <= MAX ? undefined : 'must be a number')
function checkParts(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'must be a list'
  if (value.length > MAX_PARTS) return `has more than ${MAX_PARTS} parts`
  for (const part of value) {
    if (!isRecord(part) || typeof part.question !== 'string' || !part.question) return 'has a part without a question'
    if (Object.keys(part).some((key) => !['question', 'each', 'values', 'times'].includes(key))) return 'has an unknown property'
    if (part.each !== undefined && amount(part.each)) return 'has a value that is not a number'
    if (part.times !== undefined && typeof part.times !== 'string') return 'multiplies by something that is not a question'
    if (part.values !== undefined && (!isRecord(part.values) || Object.values(part.values).some(amount))) return 'has a value that is not a number'
  }
}

export const calculationType = (checkUnit: (value: unknown) => string | undefined): QuestionType<number, CalculationSettings> => ({
  name: CALCULATION, kind: 'number',
  settings: {
    parts: checkParts, start: amount, unit: checkUnit,
    decimals: (value) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 4 ? undefined : 'must be a whole number from 0 to 4'),
    currency: (value) => (typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? undefined : 'must be a currency code such as USD'),
  },
  checkSettings: ({ parts }) => (parts?.length ? undefined : 'Choose at least one question to calculate with'),
  compute: calculate,
  parse: (value) => (typeof value === 'number' && Number.isFinite(value) ? { value } : { error: { code: 'number' } }),
  format,
})

interface Source { type: QuestionType; settings: Record<string, unknown>; restricted: boolean }
/** What is wrong with the questions a calculation uses. `earlier` are those before it. */
export function calculationProblems(settings: CalculationSettings, restricted: boolean, earlier: ReadonlyMap<string, Source>): string[] {
  const problems = new Set<string>()
  for (const { question, values = {}, times } of partsOf(settings)) {
    const source = earlier.get(question)
    const by = times === undefined ? undefined : earlier.get(times)
    if (!source || (times !== undefined && !by)) { problems.add('The calculation uses a question that does not come before it.'); continue }
    if (!canCalculate(source.type.kind) || (by && by.type.kind !== 'number')) { problems.add('The calculation uses a question it can’t calculate with.'); continue }
    // Its prices come with its choices.
    const priced = source.settings.choicesFrom !== undefined
    const choices = new Set((Array.isArray(source.settings.choices) ? source.settings.choices as Choice[] : []).map((choice) => choice?.id))
    if (Object.keys(values).some((id) => !choices.has(id))) problems.add('The calculation has a value for a choice that is gone.')
    // It would count as nothing, and nobody would notice that the price is too low.
    else if (!priced && ['choice', 'choices'].includes(source.type.kind) && !Object.keys(values).length) problems.add('The calculation has no value for any of the choices of a question.')
    // The result can say what the answer was.
    if (!restricted && (source.restricted || by?.restricted)) problems.add('The calculation uses an answer that only some people may see, so the same has to go for the result.')
  }
  return [...problems]
}

/** Leaves out what a calculation can no longer use. */
export function pruneParts(settings: CalculationSettings, earlier: ReadonlyMap<string, Pick<Source, 'type' | 'settings'>>, changed: ReadonlySet<string>): CalculationSettings {
  const parts = partsOf(settings).flatMap((part): CalculationPart[] => {
    let next = part
    if (part.times && changed.has(part.times) && earlier.get(part.times)?.type.kind !== 'number') { const { times: _, ...rest } = next; next = rest }
    if (!changed.has(part.question)) return [next]
    const source = earlier.get(part.question)
    if (!source || !canCalculate(source.type.kind)) return []
    const choices = Array.isArray(source.settings.choices) ? source.settings.choices as Choice[] : undefined
    if (!next.values) return [next]
    const { values, ...rest } = next
    return [choices ? { ...rest, values: Object.fromEntries(Object.entries(values).filter(([id]) => choices.some((choice) => choice.id === id))) } : rest]
  })
  return { ...settings, parts }
}

/** What the form has worked out, next to what the visitor typed. */
export const computedIn = (definition: FormDefinition, answers: Answers, types: QuestionTypes): Answers =>
  Object.fromEntries(definition.pages.flatMap(({ questions }) => questions.filter(({ id, type }) => types.get(type)?.compute && id in answers).map(({ id }) => [id, answers[id]])))
