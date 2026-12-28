import {
  CALCULATION, canBeFull, canLink, createQuestionTypes, defaultQuestionTypes, isLinkName, linkedQuestions, OPERATORS, PAYMENT_CURRENCIES, paymentLimits, sourcedQuestions, sourcesOf,
  type CalculationSettings, type Choice, type Condition, type FollowUp, type FormDefinition, type LocalizedText, type Page, type Payment, type Places, type Question, type QuestionType, type QuestionTypes, type Rule,
} from '../core/index.js'
import { pruneParts } from '../core/calculation.js'
import { valueFits } from '../core/validate.js'
import { mark } from './translate.js'

/*
 * Every change the builder makes to a form. Each function returns a new
 * definition and leaves the old one alone, which is what makes undo simple.
 */

export const newId = (prefix: string): string =>
  `${prefix}-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => (byte % 36).toString(36)).join('')}`

export interface Place { page: Page; pageIndex: number; question: Question; index: number }
export const listQuestions = (definition: FormDefinition): Place[] =>
  definition.pages.flatMap((page, pageIndex) => page.questions.map((question, index) => ({ page, pageIndex, question, index })))
export const findQuestion = (definition: FormDefinition, id: string) => listQuestions(definition).find(({ question }) => question.id === id)
export const findPage = (definition: FormDefinition, id: string) => definition.pages.find((page) => page.id === id)

/** Stands in for question types this copy of the builder doesn't know, so one of them can't break the screen. */
export function typesFor(definition: FormDefinition, types: QuestionTypes = defaultQuestionTypes): QuestionTypes {
  const missing = new Set(listQuestions(definition).map(({ question }) => question.type).filter((type) => !types.has(type)))
  if (!missing.size) return types
  return createQuestionTypes([...types.values(), ...[...missing].map((name): QuestionType => ({ name, kind: 'other', parse: (value) => ({ value }) }))])
}

/** Sets properties. `undefined` removes one, so saved forms stay small. */
export function patch<T extends object>(target: T, changes: Partial<T>): T {
  return Object.fromEntries(Object.entries({ ...target, ...changes }).filter(([, value]) => value !== undefined)) as T
}

export const updatePage = (definition: FormDefinition, id: string, changes: Partial<Page>): FormDefinition =>
  ({ ...definition, pages: definition.pages.map((page) => (page.id === id ? patch(page, changes) : page)) })
export const updateQuestion = (definition: FormDefinition, id: string, changes: Partial<Question>): FormDefinition =>
  ({ ...definition, pages: definition.pages.map((page) => (page.questions.some((question) => question.id === id)
    ? { ...page, questions: page.questions.map((question) => (question.id === id ? patch(question, changes) : question)) } : page)) })
export function updateSettings(definition: FormDefinition, id: string, changes: Record<string, unknown>): FormDefinition {
  const question = findQuestion(definition, id)?.question
  if (!question) return definition
  const settings = patch(question.settings ?? {}, changes)
  return updateQuestion(definition, id, { settings: Object.keys(settings).length ? settings : undefined })
}

const insert = <T>(list: readonly T[], item: T, index = list.length): T[] => [...list.slice(0, index), item, ...list.slice(index)]

/* Rules */

/** The questions a rule on this page or question may use: only those before it. */
/** Replaces what an extension keeps on a question. `undefined` removes it. */
export function setExtension(definition: FormDefinition, id: string, name: string, value: unknown): FormDefinition {
  const question = findQuestion(definition, id)?.question
  if (!question) return definition
  const extensions = patch(question.extensions ?? {}, { [name]: value })
  return updateQuestion(definition, id, { extensions: Object.keys(extensions).length ? extensions : undefined })
}

export function earlierQuestions(definition: FormDefinition, targetId: string, types: QuestionTypes): Question[] {
  const found: Question[] = []
  for (const page of definition.pages) {
    if (page.id === targetId) break
    const end = page.questions.findIndex(({ id }) => id === targetId)
    found.push(...(end < 0 ? page.questions : page.questions.slice(0, end)))
    if (end >= 0) break
  }
  return found.filter(({ type }) => (types.get(type)?.kind ?? 'none') !== 'none')
}

type Target = { id: string; label: LocalizedText | undefined; isPage: boolean }
const targets = (definition: FormDefinition): (Target & { rule: Rule })[] => definition.pages.flatMap((page) => [
  ...(page.showWhen ? [{ id: page.id, label: page.title, isPage: true, rule: page.showWhen }] : []),
  ...page.questions.flatMap(({ id, label, showWhen, ...question }) => {
    // A calculation needs its questions before it, just as a rule does.
    const conditions = [...(showWhen?.conditions ?? []), ...sourcesOf(question).map((source): Condition => ({ question: source, operator: 'answered' }))]
    return conditions.length ? [{ id, label, isPage: false, rule: { match: 'all' as const, conditions } }] : []
  }),
])
/** The pages and questions whose rule looks at this question. */
export const dependents = (definition: FormDefinition, id: string): Target[] =>
  targets(definition).filter(({ rule }) => rule.conditions.some(({ question }) => question === id))

export const mapRules = (definition: FormDefinition, change: (rule: Rule, targetId: string) => Rule | undefined): FormDefinition => ({
  ...definition,
  pages: definition.pages.map((page) => patch(page, {
    showWhen: page.showWhen && change(page.showWhen, page.id),
    questions: page.questions.map((question) => (question.showWhen ? patch(question, { showWhen: change(question.showWhen, question.id) }) : question)),
  })),
})

/** Removes the parts of rules and calculations that can no longer work, such as one about a choice that was deleted. */
export function pruneRules(definition: FormDefinition, types: QuestionTypes, /** The questions that changed. Other conditions stay as they are, also unfinished ones. */ changed: ReadonlySet<string>): FormDefinition {
  const calculated = { ...definition, pages: definition.pages.map((page) => ({ ...page, questions: page.questions.map((question) => {
    if (!sourcesOf(question).some((id) => changed.has(id))) return question
    const earlier = new Map(earlierQuestions(definition, question.id, types).map(({ id, type, settings = {} }) => [id, { type: types.get(type)!, settings }]))
    return patch(question, { settings: pruneParts(question.settings ?? {}, earlier, changed) as Record<string, unknown> })
  }) })) }
  return mapRules(calculated, (rule, targetId) => {
    const earlier = new Map(earlierQuestions(definition, targetId, types).map((question) => [question.id, question]))
    const conditions = rule.conditions.flatMap((condition): Condition[] => {
      if (!changed.has(condition.question)) return [condition]
      const source = earlier.get(condition.question)
      const type = source && types.get(source.type)
      if (!type || !OPERATORS[type.kind].includes(condition.operator)) return []
      const settings = source.settings ?? {}
      // "is any of A, B" keeps working for B when A is deleted.
      const value = Array.isArray(condition.value) && settings.choicesFrom === undefined ? condition.value.filter((id) => (settings.choices as Choice[] | undefined)?.some((choice) => choice.id === id)) : condition.value
      return valueFits(type, settings, condition.operator, value) ? [patch(condition, { value })] : []
    })
    return conditions.length ? { ...rule, conditions } : undefined
  })
}

/** A first condition that makes sense for a question: its first operator, and its first choice if it has any. */
export function startCondition(question: Question, types: QuestionTypes): Condition {
  const kind = types.get(question.type)?.kind ?? 'other'
  const choice = (question.settings?.choices as Choice[] | undefined)?.[0]?.id
  if (kind === 'choice' && choice) return { question: question.id, operator: 'is', value: choice }
  if (kind === 'choices' && choice) return { question: question.id, operator: 'includes', value: choice }
  if (kind === 'boolean') return { question: question.id, operator: 'isChecked' }
  return { question: question.id, operator: 'answered' }
}

/* Questions */

const HAS_CHOICES = new Set(['dropdown', 'radio', 'checkboxes'])
export function startQuestion(type: string, label: string, choiceLabels: string[]): Question {
  return {
    id: newId('q'), type, label,
    ...(HAS_CHOICES.has(type) && { settings: { choices: choiceLabels.map((text) => ({ id: newId('c'), label: text })) } }),
    ...(type === 'rating' && { settings: { max: 5 } }),
  }
}

export function addQuestion(definition: FormDefinition, question: Question, pageId: string, index?: number): FormDefinition {
  const page = findPage(definition, pageId)
  return page ? updatePage(definition, pageId, { questions: insert(page.questions, question, index) }) : definition
}

export function duplicateQuestion(definition: FormDefinition, id: string): { definition: FormDefinition; id: string } {
  const place = findQuestion(definition, id)
  if (!place) return { definition, id }
  // A name in links belongs to one question, and without one it can't be hidden.
  const copy = patch(structuredClone(place.question), { id: newId('q'), link: undefined, ...(place.question.link !== undefined && { hidden: undefined }) })
  return { definition: addQuestion(definition, copy, place.page.id, place.index + 1), id: copy.id }
}

/** A name for links from what the question asks: "Which course?" becomes `which-course`. */
export function freeLinkName(definition: FormDefinition, label: string): string {
  const words = label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 30).replace(/-+$/, '')
  const base = isLinkName(words) ? words : 'answer'
  const taken = new Set(linkedQuestions(definition).map(({ link }) => link.toLowerCase()))
  let name = base
  for (let count = 2; taken.has(name); count++) name = `${base}-${count}`
  return name
}
export function linkProblem(definition: FormDefinition, { id, link }: Question): string | undefined {
  if (!link) return mark('It needs a name.')
  if (!isLinkName(link)) return mark('Start with a letter, and use only letters, numbers, - and _.')
  if (linkedQuestions(definition).some((other) => other.id !== id && other.link.toLowerCase() === link.toLowerCase())) return mark('Another question has this name.')
}

export function removeQuestion(definition: FormDefinition, id: string, types: QuestionTypes): FormDefinition {
  const pages = definition.pages.map((page) => ({ ...page, questions: page.questions.filter((question) => question.id !== id) }))
  return prunePlaces(pruneRules({ ...definition, pages }, types, new Set([id])), types)
}

/** Keeps what the new type also understands, such as the choices of a dropdown that becomes a list. */
export function changeType(definition: FormDefinition, id: string, type: string, types: QuestionTypes, choiceLabels: string[], start?: Record<string, unknown>): FormDefinition {
  const question = findQuestion(definition, id)?.question
  const next = types.get(type)
  if (!question || !next) return definition
  const fresh = { ...startQuestion(type, '', choiceLabels).settings, ...structuredClone(start) }
  const settings = { ...fresh, ...Object.fromEntries(Object.entries(question.settings ?? {}).filter(([key, value]) => next.settings?.[key] && !next.settings[key]!(value))) }
  // They come from a collection, so there are none of its own.
  if (settings.choicesFrom !== undefined) delete (settings as Record<string, unknown>).choices
  const bothMissing = next.checkSettings?.(settings)
  const asked = isChoice(question.type, types) && !isChoice(type, types) ? withoutComparisons(definition, id) : definition
  return prunePlaces(pruneRules(updateQuestion(asked, id, {
    type, settings: Object.keys(settings).length && !bothMissing ? settings : Object.keys(fresh).length ? fresh : undefined,
    ...(next.kind === 'none' && { required: undefined, restricted: undefined }),
    ...(!canLink(next) && { link: undefined }),
    ...((!canLink(next) || type === CALCULATION || question.type === CALCULATION) && { hidden: undefined }),
    ...(next.compute && { required: undefined }),
  }), types, new Set([id])), types)
}

/** A move that would put a rule before the question it depends on. */
export interface Blocked { blocked: { question: LocalizedText; target: LocalizedText | undefined; targetIsPage: boolean } }
export type Moved = { definition: FormDefinition } | Blocked

function checkOrder(before: FormDefinition, after: FormDefinition): Moved {
  for (const { id, label, isPage, rule } of targets(after)) {
    const possible = new Set<string>()
    for (const page of after.pages) {
      if (page.id === id) break
      const end = page.questions.findIndex((question) => question.id === id)
      for (const question of end < 0 ? page.questions : page.questions.slice(0, end)) possible.add(question.id)
      if (end >= 0) break
    }
    const broken = rule.conditions.find(({ question }) => !possible.has(question))
    if (broken) return { blocked: { question: findQuestion(before, broken.question)?.question.label ?? '', target: label, targetIsPage: isPage } }
  }
  return { definition: after }
}

/** Moves a question to a position counted without the question itself. Refuses to break a rule. */
export function moveQuestion(definition: FormDefinition, id: string, pageId: string, index: number): Moved {
  const place = findQuestion(definition, id)
  if (!place || !findPage(definition, pageId)) return { definition }
  const pages = definition.pages.map((page) => {
    const questions = page.questions.filter((question) => question.id !== id)
    return { ...page, questions: page.id === pageId ? insert(questions, place.question, Math.max(0, Math.min(index, questions.length))) : questions }
  })
  return checkOrder(definition, { ...definition, pages })
}

/** One step up or down, crossing into the page before or after. */
export function stepQuestion(definition: FormDefinition, id: string, direction: -1 | 1): Moved | undefined {
  const place = findQuestion(definition, id)
  if (!place) return
  const { page, pageIndex, index } = place
  if (index + direction >= 0 && index + direction < page.questions.length) return moveQuestion(definition, id, page.id, index + direction)
  const next = definition.pages[pageIndex + direction]
  return next && moveQuestion(definition, id, next.id, direction < 0 ? next.questions.length : 0)
}

/* Pages */

export function addPage(definition: FormDefinition, title: string): { definition: FormDefinition; id: string } {
  const last = definition.pages.at(-1)
  // A new page looks like the one before it, so a form stays consistent.
  const page: Page = patch({ id: newId('p'), title, questions: [] as Question[] } as Page, { layout: last?.layout, image: last?.image, shade: last?.shade })
  return { definition: { ...definition, pages: [...definition.pages, page] }, id: page.id }
}
export function movePage(definition: FormDefinition, id: string, index: number): Moved {
  const page = findPage(definition, id)
  if (!page) return { definition }
  const pages = definition.pages.filter((other) => other !== page)
  return checkOrder(definition, { ...definition, pages: insert(pages, page, Math.max(0, Math.min(index, pages.length))) })
}
export function duplicatePage(definition: FormDefinition, id: string): { definition: FormDefinition; id: string } {
  const at = definition.pages.findIndex((page) => page.id === id)
  if (at < 0) return { definition, id }
  const ids = new Map([[id, newId('p')], ...definition.pages[at]!.questions.map((question): [string, string] => [question.id, newId('q')])])
  const rename = (rule?: Rule): Rule | undefined => rule && { ...rule, conditions: rule.conditions.map((condition) => ({ ...condition, question: ids.get(condition.question) ?? condition.question })) }
  const source = structuredClone(definition.pages[at]!)
  const copy = patch(source, {
    id: ids.get(id)!, showWhen: rename(source.showWhen),
    questions: source.questions.map((question) => patch(question, {
      id: ids.get(question.id)!, showWhen: rename(question.showWhen), link: undefined, ...(question.link !== undefined && { hidden: undefined }),
      ...(sourcesOf(question).length > 0 && { settings: { ...question.settings, parts: (question.settings as CalculationSettings).parts!.map((part) => patch(part, { question: ids.get(part.question) ?? part.question, times: part.times && (ids.get(part.times) ?? part.times) })) } }),
    })),
  })
  return { definition: { ...definition, pages: insert(definition.pages, copy, at + 1) }, id: copy.id }
}
export const removePage = (definition: FormDefinition, id: string, types: QuestionTypes): FormDefinition =>
  definition.pages.length > 1 ? prunePlaces(pruneRules({ ...definition, pages: definition.pages.filter((page) => page.id !== id) }, types, new Set(findPage(definition, id)?.questions.map((question) => question.id))), types) : definition

/* Calculations */

export function setCalculation(definition: FormDefinition, id: string, changes: Partial<CalculationSettings>): FormDefinition {
  const before = findQuestion(definition, id)?.question
  let next = updateSettings(definition, id, changes)
  const question = findQuestion(next, id)?.question
  // Minus three people would make it cheaper. Editors can still allow it afterwards.
  for (const source of question ? sourcesOf(question).filter((source) => !before || !sourcesOf(before).includes(source)) : []) {
    const { type, settings: { min, max } = {} } = findQuestion(next, source)?.question ?? {}
    if (type === 'number' && min === undefined && !(typeof max === 'number' && max < 0)) next = updateSettings(next, source, { min: 0 })
  }
  const restricted = question && sourcesOf(question).some((source) => findQuestion(next, source)?.question.restricted)
  return restricted && !question.restricted ? updateQuestion(next, id, { restricted: true }) : next
}

/* Choices */

export function setChoices(definition: FormDefinition, id: string, choices: Choice[], types: QuestionTypes): FormDefinition {
  const next = prunePlaces(updateSettings(definition, id, { choices }), types)
  const before = (findQuestion(definition, id)?.question.settings?.choices ?? []) as Choice[]
  // Only a missing choice can break a rule. A new name can't.
  return before.every((choice) => choices.some((other) => other.id === choice.id)) ? next : pruneRules(next, types, new Set([id]))
}

/** Takes the choices from a collection of the site, or lets people type them again. */
export function setSource(definition: FormDefinition, id: string, source: string | undefined, choiceLabels: string[], types: QuestionTypes): FormDefinition {
  const before = findQuestion(definition, id)?.question.settings?.choicesFrom
  if (before === source) return definition
  const next = updateSettings(definition, id, source === undefined ? { choicesFrom: undefined, ...startQuestion('radio', '', choiceLabels).settings } : { choicesFrom: source, choices: undefined })
  return prunePlaces(pruneRules(withoutComparisons(next, id), types, new Set([id])), types)
}
/** Takes out what rules compare with the answers of a question, which mean something else from now on. */
const withoutComparisons = (definition: FormDefinition, id: string): FormDefinition => mapRules(definition, (rule) => {
  const conditions = rule.conditions.filter(({ question, value }) => question !== id || value === undefined)
  return conditions.length ? { ...rule, conditions } : undefined
})
const isChoice = (type: string | undefined, types: QuestionTypes) => ['choice', 'choices'].includes(types.get(type ?? '')?.kind ?? '')
/**
 * The follow-ups after a question got other answers, such as choices from another collection. What they compared has
 * to be chosen again: with the old choice, an email might never go out, and without the condition, everyone would get it.
 */
export function askAgain(followUps: FollowUp[] | undefined, before: FormDefinition, after: FormDefinition, types: QuestionTypes): FollowUp[] | undefined {
  const changed = new Set(listQuestions(before).filter(({ question }) => {
    const now = findQuestion(after, question.id)?.question
    return now && isChoice(question.type, types) && (!isChoice(now.type, types) || question.settings?.choicesFrom !== now.settings?.choicesFrom)
  }).map(({ question }) => question.id))
  const compares = ({ question, value }: Condition) => changed.has(question) && value !== undefined
  if (!followUps?.some(({ when }) => when?.conditions.some(compares))) return followUps
  return followUps.map((followUp) => (followUp.when?.conditions.some(compares) ? { ...followUp, when: { ...followUp.when, conditions: followUp.when.conditions.map((condition) => (compares(condition) ? patch(condition, { value: undefined }) : condition)) } } : followUp))
}

/** The form as it is now, with what the collections offer. Only to show it: these choices are never stored. */
export const withOffered = (definition: FormDefinition, offered: Readonly<Record<string, { choices?: Choice[] }>>): FormDefinition => (sourcedQuestions(definition).length ? {
  ...definition,
  pages: definition.pages.map((page) => ({ ...page, questions: page.questions.map((question) => {
    const from = question.settings?.choicesFrom
    // Not known (yet) isn't the same as nothing.
    const choices = typeof from === 'string' ? offered[from]?.choices : undefined
    return choices ? { ...question, settings: { ...question.settings, choices } } : question
  }) })),
} : definition)

/** The same with something in the place of choices that aren't known yet, so that nothing moves when they come. */
export const withPlaceholders = (questions: readonly Question[]): Question[] => questions.map((question) => (question.settings?.choicesFrom !== undefined && !question.settings.choices
  ? { ...question, settings: { ...question.settings, choices: ['1', '2', '3'].map((id) => ({ id, label: '…' })) } } : question))

/* Places */

/** Whether only some people may see the answers. How full a choice is would tell everyone, so its limits go. */
export function setRestricted(definition: FormDefinition, id: string, on: boolean, types: QuestionTypes): FormDefinition {
  const choices = findQuestion(definition, id)?.question.settings?.choices as Choice[] | undefined
  const next = on && choices?.some(({ places }) => places) ? updateSettings(definition, id, { choices: choices.map((choice) => patch(choice, { places: undefined })) }) : definition
  const changed = prunePlaces(updateQuestion(next, id, { restricted: on || undefined }), types)
  // A result can say what the answer was, so what is calculated with it is as private. That can go through several.
  return on ? listQuestions(changed).filter(({ question }) => !question.restricted && sourcesOf(question).includes(id)).reduce((form, { question }) => setRestricted(form, question.id, true, types), changed) : changed
}

/** Removes what no longer means anything: the question that was counted, and all of it once nothing can be full. */
export function prunePlaces(definition: FormDefinition, types: QuestionTypes): FormDefinition {
  const { places } = definition
  if (!places) return definition
  if (!canBeFull(definition)) return patch(definition, { places: undefined })
  const counted = places.countBy && findQuestion(definition, places.countBy)?.question
  return places.countBy && (!counted || counted.restricted || types.get(counted.type)?.kind !== 'number') ? { ...definition, places: patch(places, { countBy: undefined }) } : definition
}

export function setPlaces(definition: FormDefinition, changes: Partial<Places>, types: QuestionTypes): FormDefinition {
  const next = { ...definition, places: patch(definition.places ?? {}, changes) }
  const counted = changes.countBy ? findQuestion(definition, changes.countBy)?.question : undefined
  const min = counted?.settings?.min
  // Nobody can take half a place, or none.
  return prunePlaces(counted ? updateSettings(next, counted.id, { integer: true, min: typeof min === 'number' && min >= 1 ? min : 1 }) : next, types)
}

/* Payment */

/** Changes what people pay. Starts it when there was none. What can't go together is taken out. */
export function setPayment(definition: FormDefinition, changes: Partial<Payment>, types: QuestionTypes): FormDefinition {
  const questionOf = (id: string | undefined) => (id === undefined ? undefined : findQuestion(definition, id)?.question)
  const [source, times] = [questionOf(changes.amountFrom), questionOf(changes.times)]
  const calculated = source?.type === 'calculation' ? source.settings?.currency : undefined
  const payment = patch<Payment>(definition.payment ?? { currency: 'USD' }, {
    ...changes, ...(changes.amountFrom !== undefined && { amount: undefined, times: undefined }), ...((changes.amount !== undefined || changes.times !== undefined) && { amountFrom: undefined }),
    // The visitor sees the calculation in its own currency, so that is the one they pay in.
    ...(typeof calculated === 'string' && PAYMENT_CURRENCIES.includes(calculated) && { currency: calculated }),
  })
  let next: FormDefinition = { ...definition, payment }
  // Nobody pays for half a person, or for none.
  if (times) next = updateSettings(next, times.id, { integer: true, min: typeof times.settings?.min === 'number' && times.settings.min >= 1 ? times.settings.min : 1 })
  // So that nobody enters less than can be paid, or less than nothing.
  if (source && types.get(source.type)?.compute === undefined && source.settings?.min === undefined) { const { min } = paymentLimits(payment.currency); next = updateSettings(next, source.id, { min: source.settings?.integer ? Math.ceil(min) : min }) }
  // The other way around: a calculation the price comes from is shown in the currency people pay in.
  const from = questionOf(payment.amountFrom)
  return changes.currency !== undefined && from?.type === 'calculation' && from.settings?.currency !== undefined ? updateSettings(next, from.id, { currency: changes.currency }) : next
}

/* Text in several languages */

/** What to show in the editor for one language: its own text, and the default's as a hint. */
export function readText(text: LocalizedText | undefined, locale: string | undefined, defaultLocale: string | undefined): { value: string; hint: string } {
  if (text === undefined || typeof text === 'string') return locale === defaultLocale ? { value: text ?? '', hint: '' } : { value: '', hint: text ?? '' }
  return { value: (locale && text[locale]) || '', hint: (locale !== defaultLocale && defaultLocale && text[defaultLocale]) || '' }
}
/** Saves plain text until there is a second language. */
export function writeText(text: LocalizedText | undefined, value: string, locale: string | undefined, defaultLocale: string | undefined): LocalizedText {
  if (!locale || !defaultLocale) return value
  const all: Record<string, string> = typeof text === 'object' ? { ...text } : text ? { [defaultLocale]: text } : {}
  all[locale] = value
  if (!value && locale !== defaultLocale) delete all[locale]
  const codes = Object.keys(all)
  return codes.every((code) => code === defaultLocale) ? all[defaultLocale] ?? '' : all
}
