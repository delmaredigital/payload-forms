import type { FormDefinition, LocalizedText, QuestionTypes } from '../core/index.js'
import { LIMITS } from '../core/index.js'
import { isRecord, own } from '../core/util.js'

/** What people answered to one question. The wording is left to the screen, which knows the form. */
export interface QuestionSummary {
  id: string
  /** Responses to a version of the form that had this question. */
  asked: number
  answered: number
  /** How often each choice was picked. A checkbox has `true` and `false`. */
  picks?: [choice: string, count: number][]
  /** For choices from a collection: the newest words there are for each. The form doesn't have them. */
  labels?: Record<string, LocalizedText>
  numbers?: { average: number; median: number; low: number; high: number; /** Single numbers, or ranges up to and without `to` when there are many. */ bars: { from: number; to: number; count: number }[] }
  dates?: { first: string; last: string }
}

interface Tally { kind: string; scale: boolean; asked: number; answered: number; picks: Map<string, number>; labels: Map<string, LocalizedText>; numbers: Map<number, number>; dates?: { first: string; last: string } }
const plusOne = <Key>(map: Map<Key, number>, key: Key) => void map.set(key, (map.get(key) ?? 0) + 1)

/** Adds up responses one at a time, so they never have to be in memory together. */
export function createSummary(versions: readonly { id: number | string; definition: FormDefinition }[], types: QuestionTypes) {
  const tallies = new Map<string, Tally>()
  /** The questions of each version that still ask for the same kind of answer. */
  const asked = new Map<number | string, string[]>()
  // The newest comes first, and says what kind of question it is.
  for (const { id, definition } of versions) {
    asked.set(id, definition.pages.flatMap(({ questions }) => questions).flatMap((question) => {
      const kind = types.get(question.type)?.kind ?? 'other'
      if (kind === 'none') return []
      if (!tallies.has(question.id)) tallies.set(question.id, { kind, scale: question.type === 'rating', asked: 0, answered: 0, picks: new Map(), labels: new Map(), numbers: new Map() })
      // A dropdown can become a list of choices. But 1,000 people aren't 1,000 stars.
      const tally = tallies.get(question.id)!
      return tally.kind === kind && tally.scale === (question.type === 'rating') ? [question.id] : []
    }))
  }
  return {
    /** The newest response first. */
    add(version: number | string, answers: unknown, chosen?: unknown) {
      for (const id of asked.get(version) ?? []) {
        const tally = tallies.get(id)!
        tally.asked++
        const answer = isRecord(answers) ? own(answers, id) : undefined
        if (answer === undefined || answer === null) continue
        tally.answered++
        const { kind } = tally
        if (kind === 'choice' || kind === 'choices') for (const choice of new Set([answer].flat())) { if (typeof choice === 'string') plusOne(tally.picks, choice) }
        const picked = isRecord(chosen) ? own(chosen, id) : undefined
        for (const [choice, one] of Object.entries(isRecord(picked) ? picked : {})) if (isRecord(one) && !tally.labels.has(choice)) tally.labels.set(choice, one.label as LocalizedText)
        if (kind === 'boolean') plusOne(tally.picks, String(answer === true))
        if (kind === 'number' && typeof answer === 'number' && Number.isFinite(answer)) plusOne(tally.numbers, answer)
        if (kind === 'date' && typeof answer === 'string') {
          const { first = answer, last = answer } = tally.dates ?? {}
          tally.dates = { first: answer < first ? answer : first, last: answer > last ? answer : last }
        }
      }
    },
    result: (): QuestionSummary[] => [...tallies].map(([id, { kind, asked, answered, picks, labels, numbers, dates }]) => ({
      id, asked, answered,
      // A site's own type can take any text as a choice.
      ...((kind === 'choice' || kind === 'choices' || kind === 'boolean') && { picks: [...picks].sort(([, a], [, b]) => b - a).slice(0, LIMITS.choices) }),
      ...(labels.size > 0 && { labels: Object.fromEntries(labels) }),
      ...(numbers.size > 0 && { numbers: describe(numbers) }),
      ...(dates && { dates }),
    })),
  }
}

/** So many different numbers get a bar each. */
const SINGLE = 10
/** Without the noise of adding up fractions. */
const tidy = (value: number) => Number(value.toPrecision(12))

export function describe(numbers: ReadonlyMap<number, number>): NonNullable<QuestionSummary['numbers']> {
  const sorted = [...numbers].sort(([a], [b]) => a - b)
  const total = sorted.reduce((sum, [, count]) => sum + count, 0)
  const at = (position: number) => { let seen = 0; return sorted.find(([, count]) => (seen += count) > position)![0] }
  const [low, high] = [sorted[0]![0], sorted.at(-1)![0]]
  return {
    // Divided first, because the sum of very large numbers isn't a number anymore.
    average: tidy(sorted.reduce((sum, [value, count]) => sum + value * (count / total), 0)),
    median: tidy(at(Math.floor((total - 1) / 2)) / 2 + at(Math.floor(total / 2)) / 2),
    low, high,
    bars: sorted.length <= SINGLE ? sorted.map(([value, count]) => ({ from: value, to: value, count })) : ranges(sorted, low, high),
  }
}

/** Up to ten ranges of the same size, with round numbers in between. */
function ranges(sorted: [number, number][], low: number, high: number) {
  const rough = (high - low) / 8
  const power = 10 ** Math.floor(Math.log10(rough))
  const round = power * [1, 2, 5, 10].find((factor) => factor * power >= rough)!
  const step = sorted.every(([value]) => Number.isInteger(value)) ? Math.max(1, round) : round
  // Numbers further apart, or closer together, than a computer can divide.
  if (!(step > 0) || !Number.isFinite(step)) return []
  const start = Math.floor(low / step) * step
  const place = (value: number) => Math.max(0, Math.floor(tidy((value - start) / step)))
  const bars = Array.from({ length: place(high) + 1 }, (_, index) => ({ from: tidy(start + index * step), to: tidy(start + (index + 1) * step), count: 0 }))
  for (const [value, count] of sorted) bars[place(value)]!.count += count
  return bars
}
