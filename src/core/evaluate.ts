import { CALCULATION } from './calculation.js'
import { extensionOf, ownError } from './extensions.js'
import { paymentDue, pricedBy } from './payment.js'
import { defaultQuestionTypes } from './questionTypes.js'
import type { AnswerError, AnswerKind, Answers, Condition, FormDefinition, Operator, Question, QuestionTypes, Rule } from './types.js'
import { isRecord, own } from './util.js'

const ANY: Operator[] = ['answered', 'notAnswered']
/** The operators a rule may use, by the kind of answer it looks at. */
export const OPERATORS: Record<AnswerKind, readonly Operator[]> = {
  text: [...ANY, 'is', 'isNot', 'contains'],
  number: [...ANY, 'is', 'isNot', 'greaterThan', 'atLeast', 'lessThan', 'atMost'],
  date: [...ANY, 'is', 'isNot', 'before', 'after'],
  choice: [...ANY, 'is', 'isNot', 'isAnyOf'],
  choices: [...ANY, 'includes', 'excludes', 'includesAny'],
  boolean: ['isChecked', 'isNotChecked'],
  other: ANY,
  none: [],
}

const isEmpty = (value: unknown) => value === undefined || value === null
  || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)
const fold = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : value)

/** `value` is a checked answer, or undefined when the visitor left the question empty. */
function holds({ operator, value: wanted }: Condition, value: any): boolean {
  if (operator === 'notAnswered') return value === undefined
  // Every other operator needs an answer: "is not red" stays false until something is picked.
  if (value === undefined) return false
  switch (operator) {
    case 'answered': return true
    case 'is': return fold(value) === fold(wanted)
    case 'isNot': return fold(value) !== fold(wanted)
    case 'contains': return String(fold(value)).includes(String(fold(wanted)))
    case 'isAnyOf': return (wanted as string[]).includes(value)
    case 'includes': return value.includes(wanted)
    case 'excludes': return !value.includes(wanted)
    case 'includesAny': return value.some((id: string) => (wanted as string[]).includes(id))
    case 'isChecked': return value === true
    case 'isNotChecked': return value === false
    case 'greaterThan': case 'after': return value > wanted!
    case 'lessThan': case 'before': return value < wanted!
    case 'atLeast': return value >= wanted!
    case 'atMost': return value <= wanted!
    default: return false
  }
}

export interface Evaluation {
  /** The ids of the pages and questions the visitor sees. */
  pages: Set<string>
  questions: Set<string>
  /** Checked answers to visible questions. Everything else that was sent is left out. */
  answers: Answers
  errors: Record<string, AnswerError>
}

/** Question types a form uses that this site doesn't have, for example because an extension was removed. */
export const missingTypes = (definition: FormDefinition, types: QuestionTypes): string[] =>
  [...new Set(definition.pages.flatMap(({ questions }) => questions.map(({ type }) => type)))].filter((type) => !types.has(type))

/**
 * Works out what a visitor sees and checks their answers, in one pass from top
 * to bottom. The browser and the server run this same function. Expects a
 * definition that `validateDefinition` accepts. `check` can refuse an answer that
 * its question type has accepted: see `checkAnswers`.
 */
export function evaluateForm(definition: FormDefinition, input: unknown, types: QuestionTypes = defaultQuestionTypes, check?: (question: Question, value: unknown) => AnswerError | undefined): Evaluation {
  const raw = isRecord(input) ? input : {}
  const result: Evaluation = { pages: new Set(), questions: new Set(), answers: {}, errors: {} }
  const { answers, errors } = result
  const invalid = new Set<string>()
  const priced = pricedBy(definition)

  // A condition on a hidden question, or on an answer that fails its check, never holds.
  const passes = (rule: Rule | undefined) => {
    if (!rule) return true
    const check = (condition: Condition) => result.questions.has(condition.question) && !invalid.has(condition.question)
      && holds(condition, own(answers, condition.question))
    return rule.match === 'any' ? rule.conditions.some(check) : rule.conditions.every(check)
  }

  const visit = (question: Question) => {
    result.questions.add(question.id)
    const type = types.get(question.type)
    if (!type) throw new Error(`Unknown question type "${question.type}"`)
    if (type.kind === 'none') return
    if (type.compute) {
      const value = type.compute(question.settings ?? {}, answers)
      if (value !== undefined) answers[question.id] = value
      // More than a computer adds up exactly. Better refused than sent without its total.
      else if (question.type === CALCULATION) { errors[question.id] = { code: 'invalid' }; invalid.add(question.id) }
      return
    }
    let value = own(raw, question.id)
    if (type.kind === 'boolean') value ??= false
    else if (isEmpty(value)) {
      if (question.required) errors[question.id] = { code: 'required' }
      return
    }
    const parsed = type.parse(value, question.settings ?? {})
    const problem = 'error' in parsed ? ownError(extensionOf(question.type), parsed.error)
      // Nobody may lower what they pay with a number below zero, also when the question allows one.
      : typeof parsed.value === 'number' && parsed.value < 0 && priced.has(question.id) ? { code: 'tooSmall', limit: 0 } : check?.(question, parsed.value)
    if (problem || 'error' in parsed) {
      // Nobody could correct it, so it counts as not answered.
      if (question.hidden) return
      errors[question.id] = problem!
      invalid.add(question.id)
      return
    }
    answers[question.id] = parsed.value
    if (type.kind === 'boolean' && question.required && parsed.value !== true) errors[question.id] = { code: 'mustBeChecked' }
  }

  for (const page of definition.pages) {
    if (!passes(page.showWhen)) continue
    result.pages.add(page.id)
    for (const question of page.questions) if (passes(question.showWhen)) visit(question)
  }
  // Said at the question the amount comes from.
  const due = paymentDue(definition, answers)
  if (due && 'error' in due && due.question !== undefined) errors[due.question] ??= due.error
  return result
}

/** Whether one condition is met, so that a form can explain itself. Matches what `evaluateForm` decided. */
export function conditionHolds({ questions, answers, errors }: Evaluation, condition: Condition): boolean {
  const { question } = condition
  if (!questions.has(question)) return false
  const answer = own(answers, question)
  if (answer === undefined && errors[question] && errors[question].code !== 'required') return false
  return holds(condition, answer)
}
