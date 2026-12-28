import type { AnswerKind, FormDefinition, LocalizedText, Operator, Question, QuestionTypes, Rule } from '../core/index.js'
import { answerText, CALCULATION, conditionHolds, defaultQuestionTypes, formatAnswer, resolveText, type Evaluation } from '../core/index.js'
import type { IconName } from './icons.js'
import { findQuestion } from './ops.js'
import { mark, type Translate } from './translate.js'

interface TypeInfo { name: string; icon: IconName; label: string; group: 'Text' | 'Choices' | 'Details' | 'Content' }
export const typeInfo: readonly TypeInfo[] = [
  { name: 'shortText', icon: 'text', label: mark('Short text'), group: mark('Text') },
  { name: 'longText', icon: 'long', label: mark('Long text'), group: mark('Text') },
  { name: 'email', icon: 'email', label: mark('Email'), group: mark('Text') },
  { name: 'phone', icon: 'phone', label: mark('Phone'), group: mark('Text') },
  { name: 'url', icon: 'url', label: mark('Web address'), group: mark('Text') },
  { name: 'radio', icon: 'radio', label: mark('One choice'), group: mark('Choices') },
  { name: 'dropdown', icon: 'dropdown', label: mark('Dropdown'), group: mark('Choices') },
  { name: 'checkboxes', icon: 'checks', label: mark('Several choices'), group: mark('Choices') },
  { name: 'checkbox', icon: 'check', label: mark('Single checkbox'), group: mark('Choices') },
  { name: 'rating', icon: 'star', label: mark('Rating'), group: mark('Choices') },
  { name: 'number', icon: 'number', label: mark('Number'), group: mark('Details') },
  { name: 'date', icon: 'date', label: mark('Date'), group: mark('Details') },
  { name: 'time', icon: 'time', label: mark('Time'), group: mark('Details') },
  { name: 'address', icon: 'home', label: mark('Address'), group: mark('Details') },
  { name: 'calculation', icon: 'sum', label: mark('Calculation'), group: mark('Details') },
  { name: 'file', icon: 'file', label: mark('File upload'), group: mark('Details') },
  { name: 'statement', icon: 'heading', label: mark('Heading or text'), group: mark('Content') },
  { name: 'image', icon: 'image', label: mark('Picture'), group: mark('Content') },
  { name: 'video', icon: 'video', label: mark('Video'), group: mark('Content') },
]
const infoFor = (type: string) => typeInfo.find(({ name }) => name === type)
export const iconFor = (type: string): IconName => infoFor(type)?.icon ?? 'custom'
/** The names in `options` are in the right language already. */
export const labelFor = (type: string, options: Record<string, { label?: string }>, t: Translate): string => {
  const known = infoFor(type)
  return options[type]?.label ?? (known ? t(known.label) : type.slice(type.indexOf('/') + 1))
}

/** What a new question starts out asking, so the form reads well before anything is typed. */
export const startLabels: Record<string, string> = {
  shortText: mark('New question'), longText: mark('New question'), email: mark('Email'), phone: mark('Phone'), url: mark('Web address'), radio: mark('New question'), dropdown: mark('New question'),
  checkboxes: mark('New question'), checkbox: mark('I agree'), rating: mark('How would you rate it?'), number: mark('How many?'), date: mark('Which date?'), time: mark('What time?'), address: mark('Address'), calculation: mark('Total'),
  statement: mark('New heading'), image: mark('Describe this picture'), video: mark('Describe this video'),
}
export const startChoices = (t: Translate) => [t('First choice'), t('Second choice')]
/** Whether a label still waits for its real text. */
export const isStartLabel = (label: string, t: Translate) => Object.values(startLabels).some((start) => /^New |^Describe /.test(start) && t(start) === label)

/** On their own, as a menu between a question and a value. */
const SAY: Record<Operator, string> = {
  answered: mark('is answered'), notAnswered: mark('is not answered'), is: mark('is'), isNot: mark('is not'), isAnyOf: mark('is any of'), contains: mark('contains'),
  includes: mark('includes'), excludes: mark('doesn’t include'), includesAny: mark('includes any of'), isChecked: mark('is checked'), isNotChecked: mark('is not checked'),
  greaterThan: mark('is more than'), lessThan: mark('is less than'), atLeast: mark('is at least'), atMost: mark('is at most'), before: mark('is before'), after: mark('is after'),
}
/** The same after “when” or “because”, where many languages put the verb last. */
const CLAUSES: Record<Operator, string> = {
  answered: mark('“{question}” is answered'), notAnswered: mark('“{question}” is not answered'), is: mark('“{question}” is {value}'), isNot: mark('“{question}” is not {value}'), isAnyOf: mark('“{question}” is any of {value}'), contains: mark('“{question}” contains {value}'),
  includes: mark('“{question}” includes {value}'), excludes: mark('“{question}” doesn’t include {value}'), includesAny: mark('“{question}” includes any of {value}'), isChecked: mark('“{question}” is checked'), isNotChecked: mark('“{question}” is not checked'),
  greaterThan: mark('“{question}” is more than {value}'), lessThan: mark('“{question}” is less than {value}'), atLeast: mark('“{question}” is at least {value}'), atMost: mark('“{question}” is at most {value}'), before: mark('“{question}” is before {value}'), after: mark('“{question}” is after {value}'),
}
export const sayOperator = (operator: Operator, t: Translate) => t(SAY[operator])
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

export interface Words { definition: FormDefinition; types: QuestionTypes; locale?: string; fallback?: string; t: Translate }
export const nameOf = (question: Pick<Question, 'label'> | undefined, words: Pick<Words, 'locale' | 'fallback' | 't'>) => plain(question?.label, words.locale, words.fallback) || words.t('Untitled question')

/** An answer as people read it. Its numbers follow the language of the screen, and the form's own words, such as a choice, that of the form. */
export function sayAnswer(question: Question, answer: unknown, types: QuestionTypes, t: Translate, locale?: string): string {
  const { type: name, settings = {} } = question
  const type = types.get(name)
  if (typeof answer === 'boolean') return answer ? t('Yes') : t('No')
  if (typeof answer !== 'number') return answerText(question, answer, types, locale)
  if (name === 'rating' && type === defaultQuestionTypes.get(name)) return t('{value} of {max}', { value: answer, max: (settings.max as number | undefined) ?? 5 })
  if (!type?.format) return answer.toLocaleString(t.locale, { useGrouping: false, maximumFractionDigits: 20 })
  return answerText(name === CALCULATION ? { ...question, settings: { ...settings, unit: resolveText(settings.unit as LocalizedText | undefined, locale) } } : question, answer, types, name === CALCULATION ? t.locale : locale)
}

const and = (parts: readonly string[], t: Translate) => parts.reduce((first, second) => t('{first} and {second}', { first, second }))
const or = (parts: readonly string[], t: Translate) => parts.reduce((first, second) => t('{first} or {second}', { first, second }))

export function sayCondition(condition: Rule['conditions'][number], words: Words): string {
  const { t } = words
  const question = findQuestion(words.definition, condition.question)?.question
  const type = question && words.types.get(question.type)
  const values = (Array.isArray(condition.value) ? condition.value : [condition.value]).map((value) =>
    // What the collection offers isn't known yet, or nothing is chosen.
    (question?.settings?.choicesFrom !== undefined && !question.settings.choices) || value === undefined ? '…' :
    question?.settings?.choices ? plain((question.settings.choices as { id: string; label: LocalizedText }[]).find(({ id }) => id === value)?.label, words.locale, words.fallback) || (question.settings.choicesFrom === undefined ? '…' : t('something no longer offered'))
      : type?.kind === 'text' ? String(value ?? '…') : (question ? sayAnswer(question, value, words.types, t, words.locale) : formatAnswer(undefined, value)) || '…')
  return t(CLAUSES[condition.operator], { question: nameOf(question, words), value: or(values.map((value) => t('“{value}”', { value })), t) })
}
export const sayRule = (rule: Rule, words: Words): string => (rule.match === 'all' ? and : or)(rule.conditions.map((condition) => sayCondition(condition, words)), words.t)

/** Why a visitor does or doesn't see something, given their answers. */
export function explain(rule: Rule | undefined, shown: boolean, seen: Evaluation, words: Words): string {
  const { t } = words
  if (!rule) return shown ? t('Always shown') : t('Its page is hidden')
  const met = rule.conditions.filter((condition) => conditionHolds(seen, condition))
  if (shown) return t('Shown because {rule}', { rule: sayRule({ match: 'all', conditions: rule.match === 'all' ? rule.conditions : met }, words) })
  const unmet = rule.conditions.filter((condition) => !met.includes(condition))
  if (rule.match === 'any' ? met.length : !unmet.length) return t('Its page is hidden')
  return t('Shows when {rule}', { rule: sayRule({ ...rule, conditions: unmet }, words) })
}
