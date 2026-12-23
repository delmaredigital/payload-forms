import type { Confirmation, FormDesign, FormScreen, PageLook } from './design.js'
import type { Payment } from './payment.js'
import type { Places } from './places.js'

/**
 * The saved shape of a form. It is plain JSON, and all of it is sent to
 * visitors, so nothing private belongs in it.
 */

/** One string for every language, or one string per locale code. */
export type LocalizedText = string | Record<string, string>

export interface Choice {
  /** Stays the same when the label changes, so answers and rules keep working. */
  id: string
  label: LocalizedText
  /** How many people can pick it. */
  places?: { max: number }
}

export type Operator =
  | 'answered' | 'notAnswered'
  | 'is' | 'isNot' | 'isAnyOf' | 'contains'
  | 'includes' | 'excludes' | 'includesAny'
  | 'isChecked' | 'isNotChecked'
  | 'greaterThan' | 'lessThan' | 'atLeast' | 'atMost'
  | 'before' | 'after'

export interface Condition {
  /** The id of a question that comes earlier in the form. */
  question: string
  operator: Operator
  value?: string | number | string[]
}

export interface Rule {
  match: 'all' | 'any'
  conditions: Condition[]
}

export interface Question {
  id: string
  type: string
  label: LocalizedText
  help?: LocalizedText
  required?: boolean
  /** `half` puts two short questions side by side where there is room. */
  width?: 'full' | 'half'
  /** Without a rule, the question is always shown. */
  showWhen?: Rule
  /** Options that belong to the question type, such as `choices` or `max`. */
  settings?: Record<string, unknown>
  /** Only people who `access.readRestricted` lets through see the answer. Counts for responses sent from then on. */
  restricted?: boolean
  /** The name a link uses to answer this question: `course` for `/register?course=bread`. */
  link?: string
  /** Never shown. The answer comes from the link or from your page, so it needs a `link`. Anyone can change a link. */
  hidden?: boolean
  /** What extensions keep on this question, by the name of the extension. Visitors can read it. */
  extensions?: Record<string, unknown>
  /** Why its settings couldn't be brought up to date. Only on published versions as they are read, never stored. @internal */
  unreadable?: string
}

export interface Page extends PageLook {
  id: string
  title?: LocalizedText
  /** A line or two under the title. */
  description?: LocalizedText
  showWhen?: Rule
  questions: Question[]
}

export interface FormDefinition {
  pages: Page[]
  submitLabel?: LocalizedText
  /** Shown before the first page. */
  welcome?: FormScreen
  confirmation?: Confirmation
  /** Without it, the form takes plain colors and the site's own fonts. */
  design?: FormDesign
  /** How many people can sign up, for forms that can be full. */
  places?: Places
  /** What people pay when they send it. */
  payment?: Payment
  /** Which version of its data each extension kept here. Written by the server. */
  versions?: Record<string, number>
}

/** Decides which rule operators a question offers. `none` takes no answer. */
export type AnswerKind = 'text' | 'number' | 'date' | 'choice' | 'choices' | 'boolean' | 'other' | 'none'

export interface AnswerError {
  code: string
  /** The limit that was missed, for `tooLong`, `tooSmall` and similar codes. */
  limit?: number | string
}

export type ParsedAnswer<Value = unknown> = { value: Value } | { error: AnswerError }

export interface QuestionType<Value = any, Settings = any> {
  name: string
  kind: AnswerKind
  /** Every setting the type accepts. Each check returns what is wrong, if anything. */
  settings?: Record<string, (value: unknown) => string | undefined>
  /** Checks that span several settings, once each one is valid. */
  checkSettings?: (settings: Settings) => string | undefined
  /**
   * Checks an answer that is not empty and returns the value to store. It gets
   * what the form's control holds, in the browser and again on the server.
   */
  parse(value: unknown, settings: Settings): ParsedAnswer<Value>
  /**
   * Works the answer out from earlier ones, so visitors only see it. Whatever is
   * sent for it is ignored. Gets the checked answers to the questions before it
   * that the visitor sees.
   */
  compute?(settings: Settings, answers: Answers): Value | undefined
  /** The answer as people read it, for emails, exports and the inbox. */
  format?(value: Value, settings: Settings, locale?: string): string
}

/**
 * One more check of an answer its question type has accepted, for something the
 * answer is passed on to. Runs in the browser and again on the server.
 */
export type AnswerCheck<Value = any> = (value: Value, question: Question) => AnswerError | undefined | void

export type QuestionTypes = ReadonlyMap<string, QuestionType>
export type Answers = Record<string, unknown>
