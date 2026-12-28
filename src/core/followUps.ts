import type { ChosenChoice } from './chosen.js'
import { conditionHolds, OPERATORS, type Evaluation } from './evaluate.js'
import { placeLimits } from './places.js'
import { checkText, defaultQuestionTypes, formatAnswer, LIMITS } from './questionTypes.js'
import type { Answers, Condition, FormDefinition, LocalizedText, Question, QuestionTypes, Rule } from './types.js'
import { isId, isRecord, own, languageOf, resolveText, stableStringify } from './util.js'
import { valueFits } from './validate.js'

/*
 * What happens after someone sends a form. This is kept apart from the
 * definition, because visitors can read the definition and must not see
 * who gets an email.
 */

export interface EmailFollowUp {
  id: string
  type: 'email'
  /** Fixed addresses, or the question that asks for one. */
  to: { addresses: string[] } | { question: string }
  subject: LocalizedText
  /** `{{question-id}}` becomes an answer, `{{answers}}` all of them. */
  message: LocalizedText
  /** The question whose answer the recipient replies to. */
  replyTo?: string
  when?: Rule
  for?: FollowUpFor
  after?: FollowUpAfter
}
export interface ActionFollowUp {
  id: string
  type: 'action'
  /** One of the actions the site offers. */
  action: string
  /** Which question fills which of its inputs. */
  inputs?: Record<string, string>
  when?: Rule
  for?: FollowUpFor
  after?: FollowUpAfter
}
/** On forms with a payment. Default: `payment`, once someone has paid. Someone with nothing to pay, or on the waiting list, isn't kept waiting for it. */
export type FollowUpAfter = 'payment' | 'sending'
export const FOLLOW_UPS_AFTER: readonly FollowUpAfter[] = ['payment', 'sending']
/** On forms with a waiting list. Default: `confirmed`, once someone has a place, which can be later. `waiting` runs when they join the list. */
export type FollowUpFor = 'confirmed' | 'waiting' | 'everyone'
export const FOLLOW_UPS_FOR: readonly FollowUpFor[] = ['confirmed', 'waiting', 'everyone']
export type FollowUp = EmailFollowUp | ActionFollowUp

/** An action as editors pick it. */
export interface ActionInfo {
  name: string
  label: string
  description?: string
  inputs?: ActionInput[]
  /** Not offered to editors. For actions an extension uses by itself. */
  hidden?: boolean
}
export interface ActionInput {
  name: string
  label: string
  /** Editors have to connect a question that every visitor answers. */
  required?: boolean
  /** The question types that fit, such as `['date']`. Default: every type. */
  types?: string[]
  /**
   * The name of one of the `answerChecks`. The visitor then hears right away that
   * an answer can't be used for this, and only on forms that use the action.
   */
  answerCheck?: string
}
/** Whether a question can fill an input. */
export const fitsInput = ({ types }: ActionInput, question: Question): boolean => !types || types.includes(question.type)

/** The checks the answers have to pass because of what they are used for, by question id. `applies` says which follow-ups count. */
export function checksOf(followUps: unknown, actions: readonly ActionInfo[], applies: (followUp: ActionFollowUp) => boolean = ({ when }) => !when): Record<string, string[]> {
  const found: Record<string, string[]> = {}
  for (const followUp of (Array.isArray(followUps) ? followUps : []) as FollowUp[]) {
    if (!isRecord(followUp) || followUp.type !== 'action' || !applies(followUp)) continue
    for (const { name, answerCheck } of actions.find(({ name }) => name === followUp.action)?.inputs ?? []) {
      const question = answerCheck && own(followUp.inputs ?? {}, name)
      if (question && !found[question]?.includes(answerCheck)) (found[question] ??= []).push(answerCheck)
    }
  }
  return found
}
export interface FollowUpIssue { id?: string; message: string }

/** Stand for the address of the payment, for its amount, and for whether someone has a place. No question can have such an id. */
export const PAYMENT_LINK = '_payment'
export const PAYMENT_AMOUNT = '_amount'
export const PLACE = '_place'
const NO_QUESTION: readonly string[] = ['answers', PAYMENT_LINK, PAYMENT_AMOUNT, PLACE]
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g
export const isEmail = (value: unknown): value is string => {
  const parsed = defaultQuestionTypes.get('email')!.parse(value, {})
  return 'value' in parsed && parsed.value === value
}
const textsOf = (text: unknown): string[] => (typeof text === 'string' ? [text] : isRecord(text) ? Object.values(text).filter((value) => typeof value === 'string') : [])
const allPlaceholders = (text: unknown): string[] => textsOf(text).flatMap((value) => [...value.matchAll(PLACEHOLDER)].map((match) => match[1]!))
/** The question ids a text puts answers in for. */
export const placeholdersIn = (text: unknown): string[] => allPlaceholders(text).filter((id) => !NO_QUESTION.includes(id))
const mentions = ({ subject, message }: Pick<EmailFollowUp, 'subject' | 'message'>, ...ids: string[]): boolean => [subject, message].some((text) => allPlaceholders(text).some((id) => ids.includes(id)))
/** Whether an email says something about the payment. */
export const mentionsPayment = (email: Pick<EmailFollowUp, 'subject' | 'message'>): boolean => mentions(email, PAYMENT_LINK, PAYMENT_AMOUNT)
/** Whether an email says if someone has a place. */
export const mentionsPlace = (email: Pick<EmailFollowUp, 'subject' | 'message'>): boolean => mentions(email, PLACE)

/** Whether an email has the address where someone pays. */
export const linksToPayment = (followUps: unknown): boolean => Array.isArray(followUps) && followUps.some((followUp) => isRecord(followUp) && allPlaceholders(followUp.message).includes(PAYMENT_LINK))

/** The questions an email needs the answers to, in the language it is sent in. */
export const answersIn = ({ to, replyTo, ...email }: EmailFollowUp, locale?: string): 'all' | Set<string> => {
  const [subject, message] = [resolveText(email.subject, locale), resolveText(email.message, locale)]
  if ([subject, message].some((text) => /\{\{\s*answers\s*\}\}/.test(text))) return 'all'
  return new Set([...placeholdersIn(subject), ...placeholdersIn(message), ...('question' in to ? [to.question] : []), ...(replyTo ? [replyTo] : [])])
}

/** Whether a rule can only hold when the other one does too. Says no when it isn't sure. */
function implies(when: unknown, rule: Rule): boolean {
  if (!isRecord(when) || !Array.isArray(when.conditions) || !when.conditions.length) return false
  const known = new Set(when.conditions.map(stableStringify))
  const wanted = rule.conditions.map(stableStringify)
  // Any one of its conditions can make it hold, so each has to be enough by itself.
  if (when.match !== 'all' && known.size > 1) return rule.match === 'any' && [...known].every((condition) => wanted.includes(condition))
  return rule.match === 'any' ? wanted.some((condition) => known.has(condition)) : wanted.every((condition) => known.has(condition))
}

/** Everything that stops a form's follow-ups from working. Accepts anything, so stored data can't crash it. */
export function validateFollowUps(input: unknown, definition: FormDefinition, types: QuestionTypes = defaultQuestionTypes, actions: readonly ActionInfo[] = []): FollowUpIssue[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) return [{ message: 'Follow-ups must be a list.' }]
  if (input.length > 20) return [{ message: 'A form can have at most 20 follow-ups.' }]
  const issues: FollowUpIssue[] = []
  const questions = new Map(definition.pages.flatMap((page) => page.questions.map((question) => [question.id, question] as const)))
  const asked = (id: unknown) => { const question = typeof id === 'string' ? questions.get(id) : undefined; return question && types.get(question.type)?.kind !== 'none' ? question : undefined }
  const alwaysAnswered = (question: Question, when: unknown) =>
    (question.required && [question.showWhen, definition.pages.find((page) => page.questions.includes(question))?.showWhen].every((rule) => !rule || implies(when, rule)))
    || (isRecord(when) && Array.isArray(when.conditions) && when.conditions.length > 0
      && when.conditions[when.match === 'any' ? 'every' : 'some']((condition) => isRecord(condition) && condition.question === question.id
        // Only an answer can make this condition true.
        && !conditionHolds({ pages: new Set(), questions: new Set([question.id]), answers: {}, errors: {} }, condition as unknown as Condition)))
  const ids = new Set<string>()
  input.forEach((followUp, index) => {
    const at = `Follow-up ${index + 1}`
    if (!isRecord(followUp) || !isId(followUp.id) || ids.has(followUp.id)) return void issues.push({ message: `${at} is broken. Remove it and add it again.` })
    const { id } = followUp
    ids.add(id)
    const add = (message: string) => issues.push({ id, message: `${at}: ${message}` })
    if (followUp.type === 'email') {
      const { to, subject, message, replyTo } = followUp
      if (isRecord(to) && 'question' in to) { if (asked(to.question)?.type !== 'email') add('choose the question that asks for the email address.') }
      else if (!isRecord(to) || !Array.isArray(to.addresses) || !to.addresses.length) add('add an email address to send it to.')
      else if (to.addresses.length > 20) add('an email can go to at most 20 addresses.')
      else for (const address of to.addresses) if (!isEmail(address)) add(`“${String(address).slice(0, 80)}” is not an email address.`)
      for (const [text, name, max] of [[subject, 'subject', LIMITS.label], [message, 'message', LIMITS.longText]] as const) {
        const problem = textsOf(text).some((part) => part.trim()) ? checkText(text, max) : undefined
        if (problem) add(`the ${name} ${problem}.`)
        else if (!textsOf(text).some((part) => part.trim())) add(`write a ${name}.`)
      }
      if (replyTo !== undefined && asked(replyTo)?.type !== 'email') add('choose an email question for replies.')
      // The address would be in every email.
      else if (replyTo !== undefined && asked(replyTo)?.restricted) add('replies can’t go to an answer that only some people may see.')
      if ([...placeholdersIn(subject), ...placeholdersIn(message)].some((id) => !asked(id))) add('the text uses an answer to a question that is no longer in the form.')
      if (!definition.payment && mentionsPayment({ subject, message } as EmailFollowUp)) add('the text mentions the payment, but this form no longer has one.')
      if (mentionsPlace({ subject, message } as EmailFollowUp) && !placeLimits(definition).size) add('the text says whether someone has a place, but this form no longer limits its places.')
    } else if (followUp.type === 'action') {
      const action = actions.find(({ name }) => name === followUp.action)
      if (!action) return void add('this site no longer offers this action.')
      const inputs = isRecord(followUp.inputs) ? followUp.inputs : {}
      for (const input of action.inputs ?? []) {
        const { name, label, required } = input
        const source = own(inputs, name)
        const question = asked(source)
        if (source === undefined ? required : !question) add(`choose the question for “${label}”.`)
        else if (question && !fitsInput(input, question)) add(`“${label}” needs another kind of question.`)
        // Without an answer, the action could only fail, long after the visitor left.
        else if (question && required && !alwaysAnswered(question, followUp.when)) add(`“${label}” needs an answer every time. Let its question always show and be required, or have this happen only when it’s answered.`)
      }
    } else add('this kind of follow-up is not known.')
    if (followUp.for !== undefined && !FOLLOW_UPS_FOR.includes(followUp.for as FollowUpFor)) issues.push({ id, message: `${at} says for whom it is in a way this site doesn’t know.` })
    if (followUp.after !== undefined && !FOLLOW_UPS_AFTER.includes(followUp.after as FollowUpAfter)) issues.push({ id, message: `${at} says when it happens in a way this site doesn’t know.` })
    if (followUp.when !== undefined) {
      const { when } = followUp
      const good = isRecord(when) && (when.match === 'all' || when.match === 'any') && Array.isArray(when.conditions) && when.conditions.length > 0 && when.conditions.every((condition) => {
        const question = isRecord(condition) ? asked(condition.question) : undefined
        const type = question && types.get(question.type)
        return Boolean(type && OPERATORS[type.kind].includes(condition.operator as never) && valueFits(type, question.settings ?? {}, condition.operator as string, condition.value))
      })
      if (!good) add('its rule needs another look.')
    }
  })
  return issues
}

export const ruleHolds = (rule: Rule | undefined, seen: Evaluation): boolean =>
  !rule || (rule.match === 'any' ? rule.conditions.some((condition) => conditionHolds(seen, condition)) : rule.conditions.every((condition) => conditionHolds(seen, condition)))

/** One answered question, ready to show or to pass on. */
export interface AnsweredQuestion {
  id: string
  type: string
  question: string
  /** The stored answer: choices are ids here. */
  answer: unknown
  /** The answer as people read it. */
  text: string
  /** For choices from a collection of the site: what was picked, by the id of the choice, with the document it stands for. */
  chosen?: Record<string, ChosenChoice>
  /** Only some people may see this answer. Think twice before passing it on. */
  restricted?: true
}

/**
 * For people who may not see restricted answers: every restricted question is
 * there, answered or not, because even that can say something.
 */
export const hideAnswers = (definition: FormDefinition, answered: readonly AnsweredQuestion[], restricted: readonly string[], locale?: string): AnsweredQuestion[] =>
  definition.pages.flatMap((page) => page.questions).flatMap((question): AnsweredQuestion[] => {
    if (restricted.includes(question.id)) return [{ id: question.id, type: question.type, question: resolveText(question.label, locale), answer: undefined, text: '•••', restricted: true as const }]
    return answered.filter(({ id }) => id === question.id)
  })

/** The answers in the order of the form, with the wording the visitor saw. `yesNo` can depend on the language of the question, which isn't always the one asked for. */
export function readAnswers(definition: FormDefinition, answers: Answers, types: QuestionTypes = defaultQuestionTypes, locale?: string, yesNo: readonly [string, string] | ((locale?: string) => readonly [string, string]) = ['Yes', 'No']): AnsweredQuestion[] {
  return definition.pages.flatMap((page) => page.questions).flatMap((question) => {
    const answer = own(answers, question.id)
    if (answer === undefined) return []
    return [{ id: question.id, type: question.type, question: resolveText(question.label, locale), answer, text: answerText(question, answer, types, locale, typeof yesNo === 'function' ? yesNo(languageOf(question.label, locale)) : yesNo), ...(question.restricted && { restricted: true as const }) }]
  })
}
export const answerText = (question: Question, answer: unknown, types: QuestionTypes, locale?: string, [yes, no]: readonly [string, string] = ['Yes', 'No']): string =>
  (typeof answer === 'boolean' ? (answer ? yes : no) : formatAnswer(types.get(question.type), answer, question.settings, locale))

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g

/**
 * Anything a mail program might turn into a link: addresses with or without
 * "https", in any script, numeric ones, and look-alike dots.
 */
export const mayBecomeLink = (text: string): boolean => {
  const plain = text.normalize('NFKC').replace(/[\u3002\uFF61]/g, '.').replace(/\p{Cf}/gu, '')
  return /:\/\/|www\.|[\p{L}\p{M}\p{N}-]\.\p{L}[\p{L}\p{M}\p{N}-]|\d{1,3}(\.\d{1,3}){3}|\[[\da-f.]*:[\da-f:.]*\]/iu.test(plain)
}

export interface EmailContent { subject: string; text: string; html: string }

/**
 * Writes the email. The editor's own formatting is applied first and answers are
 * put in afterwards as plain text, so nothing a visitor types becomes markup.
 *
 * `toVisitor` leaves out typed answers that contain a link or another email
 * address: anybody can enter someone else's address, and the site must not send
 * that person a stranger's link. Restricted answers are never written out.
 *
 * `payment` has the amount as people read it, and the address where they pay or see how it stands.
 * `place` says whether they have a place, for forms that can be full. It gets the language of the text around it, because the email may not be written in the visitor's.
 */
export function writeEmail(followUp: EmailFollowUp, answered: readonly AnsweredQuestion[], { locale, toVisitor, payment, place }: { locale?: string; toVisitor?: boolean; payment?: { amount: string; link?: string }; place?: (locale?: string) => string | undefined } = {}): EmailContent {
  const recipient = 'question' in followUp.to ? followUp.to.question : undefined
  const safe = ({ id, type, text, restricted }: AnsweredQuestion) => {
    // Emails get forwarded, and nobody can take them back.
    if (restricted) return '•••'
    // File names look like web addresses to mail programs.
    if (toVisitor && type === 'file') return '✓'
    const known = ['radio', 'dropdown', 'checkboxes'].includes(type) || (id === recipient && isEmail(text))
    return toVisitor && !known && mayBecomeLink(text) ? '…' : text
  }
  const byId = new Map(answered.map((item) => [item.id, safe(item)]))
  if (payment) byId.set(PAYMENT_AMOUNT, payment.amount)
  const [placeInSubject, placeInMessage] = [followUp.subject, followUp.message].map((text) => place?.(languageOf(text, locale)))
  const fill = (text: string, all: string, wrap: (value: string) => string, placed = placeInMessage) => text.replace(PLACEHOLDER, (_, id: string) => (id === 'answers' ? all : wrap((id === PLACE ? placed : byId.get(id)) ?? '')))
  // Our own address, so it may become a link. What would end the link or read as formatting is written the other way.
  const address = payment?.link?.replace(/[()*[\]]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  const withLink = (linked: boolean) => resolveText(followUp.message, locale)
    // For someone with nothing to pay, only its words stay.
    .replace(address ? /$^/ : /\[([^\]\n]*)\]\(\{\{\s*_payment\s*\}\}\)/g, '$1')
    .replace(/(\]\()?\{\{\s*_payment\s*\}\}/g, (_, inside: string | undefined) => (!address ? inside ?? '' : inside ? `](${address}` : linked ? `[${address}](${address})` : address))
  const message = withLink(true)
  const asLine = (value: string) => value.replace(/\s+/g, ' ').trim()
  const list = answered.map((item) => `${item.question}\n${safe(item)}`).join('\n\n')
  const table = `</p><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:0 0 16px">${answered.map((item) =>
    `<tr><td style="padding:10px 0;border-bottom:1px solid #ddd"><div style="color:#555;font-size:14px">${escapeHtml(item.question)}</div><div style="white-space:pre-wrap">${escapeHtml(safe(item))}</div></td></tr>`).join('')}</table><p style="margin:0 0 16px">`
  const paragraphs = message.trim().split(/\n\s*\n/).map((paragraph) => escapeHtml(paragraph)
    .replace(LINK, (_, label: string, url: string) => `<a href="${url}">${label}</a>`)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*\n]+)\*/g, '<em>$1</em>').replace(/\n/g, '<br>'))
  const html = paragraphs.map((paragraph) => `<p style="margin:0 0 16px">${fill(paragraph, table, (value) => escapeHtml(value).replace(/\n/g, '<br>'))}</p>`).join('').replaceAll('<p style="margin:0 0 16px"></p>', '')
  return {
    subject: asLine(fill(resolveText(followUp.subject, locale), '', asLine, placeInSubject ?? '')).slice(0, 200),
    text: fill(withLink(false).replace(LINK, '$1 ($2)').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/\*([^*\n]+)\*/g, '$1'), list, (value) => value),
    html: `<!doctype html><html><body style="margin:0;padding:24px;font:16px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a"><div style="max-width:600px;margin:0 auto">${html}</div></body></html>`,
  }
}
