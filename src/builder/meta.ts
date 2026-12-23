import type { AnswerKind, FormDefinition, LocalizedText, Operator, Question, QuestionTypes, Rule } from '../core/index.js'
import { conditionHolds, formatAnswer, resolveText, type Evaluation } from '../core/index.js'
import type { IconName } from './icons.js'
import { findQuestion } from './ops.js'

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
  { name: 'calculation', icon: 'sum', label: 'Calculation', group: 'Details' },
  { name: 'file', icon: 'file', label: 'File upload', group: 'Details' },
  { name: 'statement', icon: 'heading', label: 'Heading or text', group: 'Content' },
  { name: 'image', icon: 'image', label: 'Picture', group: 'Content' },
  { name: 'video', icon: 'video', label: 'Video', group: 'Content' },
]
export const infoFor = (type: string, options: Record<string, { label?: string }> = {}): Omit<TypeInfo, 'group'> => {
  const known = typeInfo.find(({ name }) => name === type) ?? { name: type, icon: 'custom' as const, label: type.slice(type.indexOf('/') + 1) }
  return { ...known, label: options[type]?.label ?? known.label }
}

/** What a new question starts out asking, so the form reads well before anything is typed. */
export const startLabels: Record<string, string> = {
  shortText: 'New question', longText: 'New question', email: 'Email', phone: 'Phone', url: 'Web address', radio: 'New question', dropdown: 'New question',
  checkboxes: 'New question', checkbox: 'I agree', rating: 'How would you rate it?', number: 'How many?', date: 'Which date?', time: 'What time?', address: 'Address', calculation: 'Total',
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
