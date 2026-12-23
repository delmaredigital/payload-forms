import { answerText, isRecord, resolveText, type Answers, type FormDefinition, type Question, type QuestionTypes } from '../core/index.js'

import { isEncrypted } from './encrypt.js'

/**
 * One cell. Spreadsheets run a cell that starts with = + - or @ as a formula,
 * so such text gets an apostrophe in front. In many countries they also split
 * cells at semicolons and ignore our quotes, so the same goes for whatever
 * follows a semicolon, tab or line break, with or without quotes. Numbers and phone numbers are safe.
 */
export function cell(value: string): string {
  const safe = /^[+-]?\p{Sc}?[\d\s().,-]+\p{Sc}?$/u.test(value) && !/[\t\r\n]/.test(value) ? value : value.replace(/(^|[;\t\r\n])([^\S\t\r\n]|["'])*(?=[=+\-@＝＋－＠])/g, (match, separator: string) => `${separator}'${match.slice(separator.length)}`)
  return /[",\n\r\t;]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
export const row = (cells: string[]) => `${cells.map(cell).join(',')}\r\n`

/** Every question any version ever asked: the live form's order first, then what was removed. */
export function columns(versions: readonly { definition: FormDefinition }[], types: QuestionTypes): { question: Question; removed: boolean }[] {
  const found = new Map<string, { question: Question; removed: boolean }>()
  versions.forEach(({ definition }, age) => definition.pages.forEach((page) => page.questions.forEach((question) => {
    if (!found.has(question.id) && types.get(question.type)?.kind !== 'none') found.set(question.id, { question, removed: age > 0 })
  })))
  return [...found.values()]
}

export function responseRow(response: { answers: unknown; withheld?: string[] }, cols: ReturnType<typeof columns>, definition: FormDefinition | undefined, types: QuestionTypes): string[] {
  if (isEncrypted(response.answers)) return cols.map(() => 'Can’t be read')
  const answers: Answers = isRecord(response.answers) ? response.answers : {}
  // The wording of choices is the one of the version that was answered.
  const asked = new Map(definition?.pages.flatMap((page) => page.questions.map((question) => [question.id, question] as const)))
  return cols.map(({ question }) => (response.withheld?.includes(question.id) ? 'Restricted' : Object.hasOwn(answers, question.id) ? answerText(asked.get(question.id) ?? question, answers[question.id], types) : ''))
}
export const heading = ({ question, removed }: { question: Question; removed: boolean }) => `${resolveText(question.label) || question.id}${removed ? ' (removed)' : ''}`
