import type { AnswerKind, FormDefinition, LocalizedText, Operator, Question, QuestionTypes, Rule } from '../core/index.js'
import { conditionHolds, formatAnswer, resolveText, type Evaluation } from '../core/index.js'
import { findQuestion } from './ops.js'

export const icons = {
  text: 'M3 4h10M8 4v9', long: 'M2 4h12M2 8h12M2 12h7', email: 'M2 4h12v9H2zM2 5l6 4 6-4', phone: 'M5 2h6v12H5zM7 12h2',
  url: 'M7 9a3 3 0 0 0 4 0l2-2a3 3 0 0 0-4-4M9 7a3 3 0 0 0-4 0L3 9a3 3 0 0 0 4 4', number: 'M6 2 5 14M11 2l-1 12M3 6h11M2 10h11',
  date: 'M2 4h12v10H2zM2 7h12M5 2v3M11 2v3', time: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 5v3l2 2', radio: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 6.5v3',
  checks: 'M2 2h12v12H2zM5 8l2 2 4-4', dropdown: 'M2 4h12v8H2zM9 7l1.5 2L12 7', home: 'M2 8l6-5 6 5M4 7v6h8V7', heading: 'M3 3h10M3 7h10M3 11h5',
  star: 'M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z', image: 'M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3M10.5 6h.01', video: 'M2 4h9v8H2zM11 7l3-2v6l-3-2',
  up: 'M8 13V3M4 7l4-4 4 4', down: 'M8 3v10M4 9l4 4 4-4', copy: 'M5 5h9v9H5zM2 11V2h9', bin: 'M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10',
  plus: 'M8 3v10M3 8h10', close: 'M4 4l8 8M12 4l-8 8', grip: 'M6 3h.01M10 3h.01M6 8h.01M10 8h.01M6 13h.01M10 13h.01', more: 'M3 8h.01M8 8h.01M13 8h.01',
  undo: 'M6 3 3 6l3 3M3 6h6a4 4 0 0 1 0 8H6', redo: 'M10 3l3 3-3 3M13 6H7a4 4 0 0 0 0 8h3', expand: 'M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4', shrink: 'M2 6h4V2M14 6h-4V2M2 10h4v4M14 10h-4v4',
  file: 'M4 2h5l3 3v9H4zM9 2v3h3M8 12V7.5M6 9.5l2-2 2 2', door: 'M4 14V2h8v12M2 14h12M9.5 8h.01', check: 'M3 8.5l3.5 3.5L13 4.5', custom: 'M6 2v3a1.5 1.5 0 0 0 3 0V2h5v5h-3a1.5 1.5 0 0 0 0 3h3v4H2V2z',
} as const
export type IconName = keyof typeof icons

interface TypeInfo { name: string; icon: IconName; label: string; group: 'Text' | 'Choices' | 'Details' | 'Content' }
export const typeInfo: readonly TypeInfo[] = [
  { name: 'shortText', icon: 'text', label: 'Short text', group: 'Text' },
  { name: 'longText', icon: 'long', label: 'Long text', group: 'Text' },
  { name: 'email', icon: 'email', label: 'Email', group: 'Text' },
  { name: 'phone', icon: 'phone', label: 'Phone', group: 'Text' },
  { name: 'url', icon: 'url', label: 'Web address', group: 'Text' },
  { name: 'radio', icon: 'radio', label: 'One choice', group: 'Choices' },
  { name: 'dropdown', icon: 'dropdown', label: 'Dropdown', group: 'Choices' },
  { name: 'checkboxes', icon: 'checks', label: 'Several choices', group: 'Choices' },
  { name: 'checkbox', icon: 'check', label: 'Single checkbox', group: 'Choices' },
  { name: 'rating', icon: 'star', label: 'Rating', group: 'Choices' },
  { name: 'number', icon: 'number', label: 'Number', group: 'Details' },
  { name: 'date', icon: 'date', label: 'Date', group: 'Details' },
  { name: 'time', icon: 'time', label: 'Time', group: 'Details' },
  { name: 'address', icon: 'home', label: 'Address', group: 'Details' },
  { name: 'file', icon: 'file', label: 'File upload', group: 'Details' },
  { name: 'statement', icon: 'heading', label: 'Heading or text', group: 'Content' },
  { name: 'image', icon: 'image', label: 'Picture', group: 'Content' },
  { name: 'video', icon: 'video', label: 'Video', group: 'Content' },
]
export const infoFor = (type: string, options: Record<string, { label?: string }> = {}): Omit<TypeInfo, 'group'> => {
  const known = typeInfo.find(({ name }) => name === type) ?? { name: type, icon: 'custom' as const, label: type }
  return { ...known, label: options[type]?.label ?? known.label }
}

/** What a new question starts out asking, so the form reads well before anything is typed. */
export const startLabels: Record<string, string> = {
  shortText: 'New question', longText: 'New question', email: 'Email', phone: 'Phone', url: 'Web address', radio: 'New question', dropdown: 'New question',
  checkboxes: 'New question', checkbox: 'I agree', rating: 'How would you rate it?', number: 'How many?', date: 'Which date?', time: 'What time?', address: 'Address',
  statement: 'New heading', image: 'Describe this picture', video: 'Describe this video',
}
export const startChoices = ['First choice', 'Second choice']

const SAY: Record<Operator, string> = {
  answered: 'is answered', notAnswered: 'is not answered', is: 'is', isNot: 'is not', isAnyOf: 'is any of', contains: 'contains',
  includes: 'includes', excludes: 'doesn’t include', includesAny: 'includes any of', isChecked: 'is checked', isNotChecked: 'is not checked',
  greaterThan: 'is more than', lessThan: 'is less than', atLeast: 'is at least', atMost: 'is at most', before: 'is before', after: 'is after',
}
export const sayOperator = (operator: Operator) => SAY[operator]
/** The most useful operators first. `answered` leads for text, where comparing exact words is rare. */
export const operatorOrder: Record<AnswerKind, readonly Operator[]> = {
  text: ['answered', 'notAnswered', 'is', 'isNot', 'contains'], number: ['is', 'isNot', 'atLeast', 'atMost', 'greaterThan', 'lessThan', 'answered', 'notAnswered'],
  date: ['is', 'isNot', 'before', 'after', 'answered', 'notAnswered'], choice: ['is', 'isNot', 'isAnyOf', 'answered', 'notAnswered'],
  choices: ['includes', 'excludes', 'includesAny', 'answered', 'notAnswered'], boolean: ['isChecked', 'isNotChecked'], other: ['answered', 'notAnswered'], none: [],
}
export const needsValue = (operator: Operator) => !['answered', 'notAnswered', 'isChecked', 'isNotChecked'].includes(operator)
export const takesList = (operator: Operator) => operator === 'isAnyOf' || operator === 'includesAny'

/** Labels can hold `**bold**` and links. Lists and sentences show the words only. */
export const plain = (text: LocalizedText | undefined, locale?: string, fallback?: string) =>
  resolveText(text, locale, fallback).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*?([^*]+)\*\*?/g, '$1').trim()

export interface Words { definition: FormDefinition; types: QuestionTypes; locale?: string; fallback?: string }
export const nameOf = (question: Pick<Question, 'label'> | undefined, words: Pick<Words, 'locale' | 'fallback'>) => plain(question?.label, words.locale, words.fallback) || 'Untitled question'

export function sayCondition(condition: Rule['conditions'][number], words: Words): string {
  const question = findQuestion(words.definition, condition.question)?.question
  const name = `“${nameOf(question, words)}”`
  if (!needsValue(condition.operator)) return `${name} ${SAY[condition.operator]}`
  const type = question && words.types.get(question.type)
  const values = (Array.isArray(condition.value) ? condition.value : [condition.value]).map((value) =>
    question?.settings?.choices ? plain((question.settings.choices as { id: string; label: LocalizedText }[]).find(({ id }) => id === value)?.label, words.locale, words.fallback) || '…'
      : type?.kind === 'text' ? String(value ?? '…') : formatAnswer(type, value, question?.settings, words.locale) || '…')
  return `${name} ${SAY[condition.operator]} ${values.map((value) => `“${value}”`).join(' or ')}`
}
export const sayRule = (rule: Rule, words: Words): string => rule.conditions.map((condition) => sayCondition(condition, words)).join(rule.match === 'all' ? ' and ' : ' or ')

/** Why a visitor does or doesn't see something, given their answers. */
export function explain(rule: Rule | undefined, shown: boolean, seen: Evaluation, words: Words): string {
  if (!rule) return shown ? 'Always shown' : 'Its page is hidden'
  const met = rule.conditions.filter((condition) => conditionHolds(seen, condition))
  if (shown) return `Shown because ${(rule.match === 'all' ? rule.conditions : met).map((condition) => sayCondition(condition, words)).join(' and ')}`
  const unmet = rule.conditions.filter((condition) => !met.includes(condition))
  if (rule.match === 'any' ? met.length : !unmet.length) return 'Its page is hidden'
  return `Shows when ${unmet.map((condition) => sayCondition(condition, words)).join(rule.match === 'all' ? ' and ' : ' or ')}`
}
