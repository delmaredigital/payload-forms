import { calculationProblems, CALCULATION } from './calculation.js'
import { checkDesign, checkLook, isSafeUrl } from './design.js'
import { OPERATORS } from './evaluate.js'
import { extensionOf, isExtensionName } from './extensions.js'
import { checkText, defaultQuestionTypes, isPlaces, LIMITS } from './questionTypes.js'
import { paymentProblems } from './payment.js'
import { placeLimits, sourcedQuestions } from './places.js'
import { canLink, isLinkName } from './prefill.js'
import type { Choice, FormDefinition, Question, QuestionType, QuestionTypes, Rule } from './types.js'
import { isId, isRecord, RESERVED_IDS } from './util.js'

export interface DefinitionIssue {
  /** Where the problem is, such as `['pages', 0, 'questions', 2, 'label']`. */
  path: (string | number)[]
  /** The page or question the builder should point at. */
  id?: string
  message: string
}

const LOOK = ['layout', 'image', 'shade']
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
  const earlier = new Map<string, { type: QuestionType; settings: Record<string, unknown>; restricted: boolean; question: Question; page?: Rule }>()
  const ids = new Set<string>()
  const links = new Set<string>()
  const claim = (id: unknown, path: Path, what: string) => {
    if (!isId(id)) return report([...path, 'id'], `${what} has no valid id.`)
    if (RESERVED_IDS.has(id)) report([...path, 'id'], `The id "${id}" has a meaning of its own. Choose another one.`, id)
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
  known(input, ['pages', 'submitLabel', 'welcome', 'confirmation', 'design', 'places', 'payment', 'versions'], [])
  if (input.versions !== undefined && (!isRecord(input.versions) || !Object.entries(input.versions).every(([name, version]) => isExtensionName(name) && Number.isInteger(version) && (version as number) > 0))) report(['versions'], 'What extensions keep on this form is not valid.')
  const checkAlt = (alt: unknown) => checkText(alt, LIMITS.label, { optional: true })
  const look = (value: Record<string, unknown>, path: Path, id?: unknown) => {
    for (const [key, message] of checkLook(value, checkAlt)) report([...path, key], message, id)
  }
  const screen = (key: 'welcome' | 'confirmation', name: string, extra: string[] = []) => {
    const value = input[key]
    if (value === undefined) return
    if (!isRecord(value)) return report([key], `The ${name} is not valid.`, key)
    known(value, ['title', 'message', 'button', ...LOOK, ...extra], [key], key)
    text(value.title, LIMITS.label, [key, 'title'], `The title of the ${name}`, true, key)
    text(value.message, LIMITS.help, [key, 'message'], `The text of the ${name}`, true, key)
    text(value.button, LIMITS.label, [key, 'button'], `The button of the ${name}`, true, key)
    look(value, [key], key)
  }
  screen('welcome', 'welcome page')
  screen('confirmation', 'thank-you page', ['url'])
  if (isRecord(input.confirmation) && input.confirmation.url !== undefined && !isSafeUrl(input.confirmation.url)) {
    report(['confirmation', 'url'], 'The link on the thank-you page must start with https:// or /.', 'confirmation')
  }
  if (input.design !== undefined) for (const [key, message] of checkDesign(input.design, checkAlt)) report(['design', ...(key ? [key] : [])], message, 'design')
  text(input.submitLabel, LIMITS.label, ['submitLabel'], 'The button label', true)
  if (input.pages.length > LIMITS.pages) report(['pages'], `A form can have up to ${LIMITS.pages} pages.`)

  let count = 0
  let answerable = 0
  input.pages.forEach((page: unknown, pageIndex) => {
    const path: Path = ['pages', pageIndex]
    if (!isRecord(page) || !Array.isArray(page.questions)) return report(path, 'The page is not valid.')
    known(page, ['id', 'title', 'description', 'showWhen', 'questions', ...LOOK], path, page.id)
    claim(page.id, path, 'A page')
    text(page.title, LIMITS.label, [...path, 'title'], 'The page title', true, page.id)
    text(page.description, LIMITS.help, [...path, 'description'], 'The page text', true, page.id)
    look(page, path, page.id)
    rule(page.showWhen, [...path, 'showWhen'], page.id)

    page.questions.forEach((question: unknown, index) => {
      const at: Path = [...path, 'questions', index]
      count++
      if (!isRecord(question)) return report(at, 'The question is not valid.')
      const { id } = question
      known(question, ['id', 'type', 'label', 'help', 'required', 'width', 'showWhen', 'settings', 'restricted', 'link', 'hidden', 'extensions'] satisfies (keyof Question)[], at, id)
      claim(id, at, 'A question')
      text(question.label, LIMITS.label, [...at, 'label'], 'The label', false, id)
      text(question.help, LIMITS.help, [...at, 'help'], 'The help text', true, id)
      if (question.required !== undefined && typeof question.required !== 'boolean') report([...at, 'required'], 'Required must be on or off.', id)
      if (question.restricted !== undefined && typeof question.restricted !== 'boolean') report([...at, 'restricted'], 'Restricted must be on or off.', id)
      // How full a choice is shows on the form itself, so it would tell everyone what people answered.
      if (question.restricted === true && isRecord(question.settings) && (question.settings.choicesFrom !== undefined || (Array.isArray(question.settings.choices) && question.settings.choices.some((choice) => isRecord(choice) && choice.places !== undefined)))) report([...at, 'restricted'], 'A question that only some people may see can’t have choices that can be full.', id)
      if (question.link !== undefined) {
        const name = String(question.link).toLowerCase()
        if (!isLinkName(question.link)) report([...at, 'link'], 'The name in the link starts with a letter and has only letters, numbers, - and _.', id)
        else if (links.has(name)) report([...at, 'link'], `Another question uses the name “${question.link}” in links too.`, id)
        links.add(name)
      }
      if (question.hidden !== undefined && typeof question.hidden !== 'boolean') report([...at, 'hidden'], 'Hidden must be on or off.', id)
      const type = typeof question.type === 'string' ? types.get(question.type) : undefined
      if (question.hidden === true && question.link === undefined && !type?.compute) report([...at, 'hidden'], 'A hidden question needs a name that a link can use, or it could never be answered.', id)
      if (question.hidden === true && question.required === true) report([...at, 'required'], 'Visitors can’t answer a hidden question, so it can’t be required.', id)
      if (question.width !== undefined && question.width !== 'full' && question.width !== 'half') report([...at, 'width'], 'The width must be full or half.', id)
      rule(question.showWhen, [...at, 'showWhen'], id)
      // What is in it is for each extension to check. An extension may also be gone, and that must not stop anyone.
      if (question.extensions !== undefined && (!isRecord(question.extensions) || !Object.keys(question.extensions).every(isExtensionName))) report([...at, 'extensions'], 'What extensions keep on this question is not valid.', id)
      else if (JSON.stringify(question.extensions ?? {}).length > LIMITS.longText) report([...at, 'extensions'], 'Extensions keep too much on this question.', id)

      if (!type) {
        const extension = extensionOf(String(question.type))
        return report([...at, 'type'], `There is no question type "${String(question.type)}".${extension ? ` It comes from the extension "${extension}".` : ''}`, id)
      }
      if (type.kind !== 'none' && !type.compute && question.hidden !== true) answerable++
      if (type.compute && question.required === true) report([...at, 'required'], 'Visitors don’t answer this themselves, so it can’t be required.', id)
      if (question.link !== undefined && !canLink(type)) report([...at, 'link'], 'A link can’t answer this kind of question.', id)
      const settings = question.settings ?? {}
      if (!isRecord(settings)) return report([...at, 'settings'], 'The settings are not valid.', id)
      const before = issues.length
      known(settings, Object.keys(type.settings ?? {}), [...at, 'settings'], id)
      for (const [key, problem] of settingProblems(type, settings)) {
        report([...at, 'settings', key], `${key} ${problem}.`.replace(' :', ':'), id)
      }
      const problem = issues.length === before ? type.checkSettings?.(settings) : undefined
      if (problem) report([...at, 'settings'], `${problem}.`, id)
      if (question.type === CALCULATION && !problem && issues.length === before) for (const message of calculationProblems(settings, question.restricted === true, earlier)) report([...at, 'settings', 'parts'], message, id)
      if (isId(id)) earlier.set(id, { type, settings, restricted: question.restricted === true, question: question as unknown as Question, page: page.showWhen as Rule | undefined })
    })
  })
  if (count > LIMITS.questions) report(['pages'], `A form can have up to ${LIMITS.questions} questions.`)
  if (!answerable) report(['pages'], count ? 'The form has no questions that visitors can answer.' : 'The form has no questions.')

  if (input.payment !== undefined) {
    // An issue somewhere else can make a question look as if it were gone.
    for (const [key, message, question] of paymentProblems(input.payment, earlier, types, (value) => checkText(value, 250))) report(['payment', ...(key ? [key] : [])], message, question ?? 'payment')
  }
  const { places } = input
  if (places === undefined) return issues
  if (!isRecord(places)) return [...issues, { path: ['places'], message: 'The places are not valid.', id: 'places' }]
  known(places, ['max', 'countBy', 'waitingList', 'waiting', 'showLeft'], ['places'], 'places')
  if (places.max !== undefined && !isPlaces(places.max)) report(['places', 'max'], `The number of places must be a whole number from 1 to ${LIMITS.places}.`, 'places')
  for (const key of ['waitingList', 'showLeft']) if (places[key] !== undefined && typeof places[key] !== 'boolean') report(['places', key], `${key} must be on or off.`, 'places')
  if (places.waiting !== undefined) {
    if (!isRecord(places.waiting)) report(['places', 'waiting'], 'The text for the waiting list is not valid.', 'places')
    else {
      known(places.waiting, ['title', 'message'], ['places', 'waiting'], 'places')
      text(places.waiting.title, LIMITS.label, ['places', 'waiting', 'title'], 'The title for the waiting list', true, 'places')
      text(places.waiting.message, LIMITS.help, ['places', 'waiting', 'message'], 'The text for the waiting list', true, 'places')
    }
  }
  if (places.countBy !== undefined) {
    const source = earlier.get(places.countBy as string)
    if (source?.type.kind !== 'number') report(['places', 'countBy'], 'The question that says how many places someone needs is gone. Choose another one.', 'places')
    else if (source.restricted) report(['places', 'countBy'], 'The question that says how many places someone needs can’t be one that only some people may see.', places.countBy)
    // Nobody can take half a place, or none.
    else if (source.settings.integer !== true || typeof source.settings.min !== 'number' || source.settings.min < 1) report(['places', 'countBy'], 'The question that says how many places someone needs must ask for a whole number of 1 or more.', places.countBy)
  }
  // Settings that do nothing would let someone believe the form can be full.
  if (!issues.length && !placeLimits(input as unknown as FormDefinition).size && !sourcedQuestions(input as unknown as FormDefinition).length) report(['places'], 'Say how many places there are, for the form or for a choice.', 'places')
  return issues
}

/** What is wrong with single settings of a question, by their names. */
export const settingProblems = (type: QuestionType, settings: Record<string, unknown>): [string, string][] =>
  Object.entries(type.settings ?? {}).flatMap(([key, check]): [string, string][] => {
    const problem = settings[key] === undefined && (key !== 'choices' || settings.choicesFrom !== undefined) ? undefined : check(settings[key])
    return problem ? [[key, problem]] : []
  })

/**
 * Questions whose settings their type can't work with, such as after an update of
 * an extension. `custom` names the types that aren't built in. What was once
 * published with a built-in one keeps working.
 */
export const misfits = (definition: Pick<FormDefinition, 'pages'>, types: QuestionTypes, custom: ReadonlySet<string>): string[] =>
  definition.pages.flatMap(({ questions }) => questions.flatMap(({ id, type: name, settings, unreadable }) => {
    if (unreadable) return [`${id} (${name}): ${unreadable}`]
    const type = types.get(name)
    if (!type || !custom.has(name)) return []
    const { choices: _, ...rest } = settings ?? {}
    // The server filled these in just now. None at all is fine too.
    const given = rest.choicesFrom === undefined ? settings ?? {} : rest
    const unknown = Object.keys(given).find((key) => !Object.hasOwn(type.settings ?? {}, key))
    let problem: string | undefined
    try {
      problem = unknown ? `"${unknown}" is not known` : settingProblems(type, given)[0]?.join(' ') ?? type.checkSettings?.(given)
    } catch (error) {
      // It met something it didn't expect, which says enough.
      problem = (error instanceof Error && error.message) || 'they can’t be checked'
    }
    return problem ? [`${id} (${name}): ${problem}`] : []
  }))

export function valueFits(type: QuestionType, settings: Record<string, unknown>, operator: string, value: unknown): boolean {
  if (NO_VALUE.has(operator)) return value === undefined
  if (type.kind === 'choice' || type.kind === 'choices') {
    // Which ones there are changes all the time. A rule only compares ids, also with one that is gone.
    if (settings.choicesFrom !== undefined) return LIST_VALUE.has(operator) ? Array.isArray(value) && value.length > 0 && value.every(isId) : isId(value)
    const choices = new Set((Array.isArray(settings.choices) ? settings.choices : []).map((choice: Choice) => choice?.id))
    const wanted = LIST_VALUE.has(operator) ? value : [value]
    return Array.isArray(wanted) && wanted.length > 0 && wanted.every((id) => choices.has(id))
  }
  if (type.kind === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type.kind === 'date') return 'value' in type.parse(value, {})
  return typeof value === 'string' && value.trim() !== '' && value.length <= LIMITS.shortText
}
