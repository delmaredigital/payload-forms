import { OPERATORS } from './evaluate.js'
import { checkText, defaultQuestionTypes, LIMITS } from './questionTypes.js'
import type { Choice, Question, QuestionType, QuestionTypes } from './types.js'
import { isId, isRecord } from './util.js'

export interface DefinitionIssue {
  /** Where the problem is, such as `['pages', 0, 'questions', 2, 'label']`. */
  path: (string | number)[]
  /** The page or question the builder should point at. */
  id?: string
  message: string
}

const NO_VALUE = new Set(['answered', 'notAnswered', 'isChecked', 'isNotChecked'])
const LIST_VALUE = new Set(['isAnyOf', 'includesAny'])

/**
 * Checks a form before it can be published. Returns every problem found, or an
 * empty list. Unknown properties are refused: a misspelled `showWhen` would
 * otherwise show a question to everyone.
 */
export function validateDefinition(input: unknown, types: QuestionTypes = defaultQuestionTypes): DefinitionIssue[] {
  const issues: DefinitionIssue[] = []
  type Path = DefinitionIssue['path']
  const report = (path: Path, message: string, id?: unknown) =>
    void issues.push({ path, message, ...(typeof id === 'string' ? { id } : {}) })
  const known = (record: Record<string, unknown>, keys: string[], path: Path, id?: unknown) => {
    for (const key of Object.keys(record)) if (!keys.includes(key)) report([...path, key], `Unknown property "${key}".`, id)
  }
  const text = (value: unknown, max: number, path: Path, name: string, optional: boolean, id?: unknown) => {
    if (optional && value === undefined) return
    const problem = checkText(value, max, { optional })
    if (problem) report(path, `${name} ${problem}.`, id)
  }

  // Questions seen so far: a rule may only look back.
  const earlier = new Map<string, { type: QuestionType; settings: Record<string, unknown> }>()
  const ids = new Set<string>()
  const claim = (id: unknown, path: Path, what: string) => {
    if (!isId(id)) return report([...path, 'id'], `${what} has no valid id.`)
    if (ids.has(id)) report([...path, 'id'], `The id "${id}" is used twice.`, id)
    ids.add(id)
  }

  const rule = (value: unknown, path: Path, id: unknown) => {
    if (value === undefined) return
    if (!isRecord(value) || !Array.isArray(value.conditions) || !value.conditions.length || (value.match !== 'all' && value.match !== 'any')) {
      return report(path, 'The rule is not complete.', id)
    }
    known(value, ['match', 'conditions'], path, id)
    if (value.conditions.length > LIMITS.conditions) report(path, `A rule can have up to ${LIMITS.conditions} conditions.`, id)
    value.conditions.forEach((condition: unknown, index) => {
      const at = [...path, 'conditions', index]
      if (!isRecord(condition)) return report(at, 'The condition is not complete.', id)
      known(condition, ['question', 'operator', 'value'], at, id)
      const source = earlier.get(condition.question as string)
      if (!source) return report(at, 'The rule points to a question that does not come before this one.', id)
      const { type, settings } = source
      const operator = condition.operator as string
      if (!(OPERATORS[type.kind] as readonly string[]).includes(operator)) return report(at, `"${operator}" does not work with that question.`, id)
      if (!valueFits(type, settings, operator, condition.value)) report([...at, 'value'], 'The rule compares with a value that question cannot have.', id)
    })
  }

  if (!isRecord(input) || !Array.isArray(input.pages) || !input.pages.length) {
    report(['pages'], 'The form has no pages.')
    return issues
  }
  known(input, ['pages', 'submitLabel', 'confirmation'], [])
  text(input.submitLabel, LIMITS.label, ['submitLabel'], 'The button label', true)
  if (input.confirmation !== undefined) {
    if (!isRecord(input.confirmation)) report(['confirmation'], 'The confirmation is not valid.')
    else {
      known(input.confirmation, ['title', 'message'], ['confirmation'])
      text(input.confirmation.title, LIMITS.label, ['confirmation', 'title'], 'The confirmation title', true)
      text(input.confirmation.message, LIMITS.help, ['confirmation', 'message'], 'The confirmation message', true)
    }
  }
  if (input.pages.length > LIMITS.pages) report(['pages'], `A form can have up to ${LIMITS.pages} pages.`)

  let count = 0
  let answerable = 0
  input.pages.forEach((page: unknown, pageIndex) => {
    const path: Path = ['pages', pageIndex]
    if (!isRecord(page) || !Array.isArray(page.questions)) return report(path, 'The page is not valid.')
    known(page, ['id', 'title', 'showWhen', 'questions'], path, page.id)
    claim(page.id, path, 'A page')
    text(page.title, LIMITS.label, [...path, 'title'], 'The page title', true, page.id)
    rule(page.showWhen, [...path, 'showWhen'], page.id)

    page.questions.forEach((question: unknown, index) => {
      const at: Path = [...path, 'questions', index]
      count++
      if (!isRecord(question)) return report(at, 'The question is not valid.')
      const { id } = question
      known(question, ['id', 'type', 'label', 'help', 'required', 'showWhen', 'settings'] satisfies (keyof Question)[], at, id)
      claim(id, at, 'A question')
      text(question.label, LIMITS.label, [...at, 'label'], 'The label', false, id)
      text(question.help, LIMITS.help, [...at, 'help'], 'The help text', true, id)
      if (question.required !== undefined && typeof question.required !== 'boolean') report([...at, 'required'], 'Required must be on or off.', id)
      rule(question.showWhen, [...at, 'showWhen'], id)

      const type = typeof question.type === 'string' ? types.get(question.type) : undefined
      if (!type) return report([...at, 'type'], `There is no question type "${String(question.type)}".`, id)
      if (type.kind !== 'none') answerable++
      const settings = question.settings ?? {}
      if (!isRecord(settings)) return report([...at, 'settings'], 'The settings are not valid.', id)
      const before = issues.length
      known(settings, Object.keys(type.settings ?? {}), [...at, 'settings'], id)
      for (const [key, check] of Object.entries(type.settings ?? {})) {
        if (settings[key] === undefined && key !== 'choices') continue
        const problem = check(settings[key])
        if (problem) report([...at, 'settings', key], `${key} ${problem}.`.replace(' :', ':'), id)
      }
      const problem = issues.length === before ? type.checkSettings?.(settings) : undefined
      if (problem) report([...at, 'settings'], `${problem}.`, id)
      if (isId(id)) earlier.set(id, { type, settings })
    })
  })
  if (count > LIMITS.questions) report(['pages'], `A form can have up to ${LIMITS.questions} questions.`)
  if (!answerable) report(['pages'], 'The form has no questions.')
  return issues
}

function valueFits(type: QuestionType, settings: Record<string, unknown>, operator: string, value: unknown): boolean {
  if (NO_VALUE.has(operator)) return value === undefined
  if (type.kind === 'choice' || type.kind === 'choices') {
    const choices = new Set((Array.isArray(settings.choices) ? settings.choices : []).map((choice: Choice) => choice?.id))
    const wanted = LIST_VALUE.has(operator) ? value : [value]
    return Array.isArray(wanted) && wanted.length > 0 && wanted.every((id) => choices.has(id))
  }
  if (type.kind === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type.kind === 'date') return 'value' in type.parse(value, {})
  return typeof value === 'string' && value.trim() !== '' && value.length <= LIMITS.shortText
}
