import { calculationType } from './calculation.js'
import { checkImage, videoSource } from './design.js'
import { fileQuestion } from './files.js'
import type { AnswerError, Choice, LocalizedText, ParsedAnswer, QuestionType, QuestionTypes } from './types.js'
import { isId, isRecord, isStorable, own, resolveText } from './util.js'

export const LIMITS = {
  /** Places in a form, or in one choice. */
  places: 5_000,
  pages: 50, questions: 200, choices: 300, conditions: 20,
  label: 1_000, help: 5_000, shortText: 500, longText: 10_000,
}

const fail = (code: string, limit?: AnswerError['limit']): { error: AnswerError } =>
  ({ error: limit === undefined ? { code } : { code, limit } })

/** Checks a text or its translations. Returns what is wrong, if anything. */
export function checkText(value: unknown, max: number, { optional = false } = {}): string | undefined {
  const texts = typeof value === 'string' ? [value] : isRecord(value) ? Object.values(value) : undefined
  if (!texts?.every((text) => typeof text === 'string')) return 'must be text'
  if (!optional && !texts.some((text) => (text as string).trim())) return 'is empty'
  if (texts.some((text) => (text as string).length > max)) return `is longer than ${max} characters`
  if (texts.some((text) => !isStorable(text as string))) return 'contains characters that cannot be stored'
}

const oneOf = (...options: string[]) => (value: unknown) => (options.includes(value as string) ? undefined : `must be ${options.join(' or ')}`)
const wholeNumber = (min: number, max: number) => (value: unknown) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max
    ? undefined : `must be a whole number from ${min} to ${max}`
const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number')
const boolean = (value: unknown) => (typeof value === 'boolean' ? undefined : 'must be true or false')
const shortLabel = (value: unknown) => checkText(value, 60, { optional: true })
const ordered = (low: string, high: string) => (settings: Record<string, any>) =>
  settings[low] !== undefined && settings[high] !== undefined && settings[low] > settings[high]
    ? `${low} is above ${high}` : undefined

export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}
const dateSetting = (value: unknown) => (isDate(value) ? undefined : 'must be a date such as 2026-05-31')

/** Reads one line or several lines of text, trimmed. */
function text(value: unknown, settings: { minLength?: number; maxLength?: number }, max: number): ParsedAnswer<string> {
  if (typeof value !== 'string' || !isStorable(value)) return fail('invalid')
  const trimmed = value.trim()
  const limit = settings.maxLength ?? max
  if (trimmed.length > limit) return fail('tooLong', limit)
  if (settings.minLength !== undefined && trimmed.length < settings.minLength) return fail('tooShort', settings.minLength)
  return { value: trimmed }
}
const textType = (name: string, max: number): QuestionType<string> => ({
  name, kind: 'text',
  settings: {
    minLength: wholeNumber(1, max), maxLength: wholeNumber(1, max),
    // What the browser may fill in. WCAG asks for it on questions about the visitor.
    ...(name === 'shortText' && { purpose: oneOf('name', 'given-name', 'family-name', 'organization', 'organization-title', 'bday-year', 'nickname', 'username') }),
  },
  checkSettings: ordered('minLength', 'maxLength'),
  parse: (value, settings) => {
    const parsed = text(value, settings, max)
    return name === 'shortText' && 'value' in parsed && /[\r\n]/.test(parsed.value) ? fail('invalid') : parsed
  },
})
const patternType = (name: string, code: string, max: number, test: (value: string) => boolean): QuestionType<string> => ({
  name, kind: 'text',
  parse: (value) => {
    const parsed = text(value, {}, max)
    return 'value' in parsed && !test(parsed.value) ? fail(code) : parsed
  },
})

export const isPlaces = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= LIMITS.places
const choicesOf = (settings: { choices?: Choice[] }) => settings.choices ?? []
function checkChoices(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length) return 'needs at least one choice'
  if (value.length > LIMITS.choices) return `has more than ${LIMITS.choices} choices`
  const seen = new Set<string>()
  for (const choice of value) {
    if (!isRecord(choice) || !isId(choice.id)) return 'has a choice without a valid id'
    // Rules ignore upper and lower case, so ids can't differ only by that.
    if (seen.has(choice.id.toLowerCase())) return `uses the choice id "${choice.id}" twice`
    seen.add(choice.id.toLowerCase())
    if (Object.keys(choice).some((key) => key !== 'id' && key !== 'label' && key !== 'places')) return `has an unknown property on choice "${choice.id}"`
    if (choice.places !== undefined && (!isRecord(choice.places) || Object.keys(choice.places).join() !== 'max' || !isPlaces(choice.places.max))) return `: the places of choice "${choice.id}" must be a whole number from 1 to ${LIMITS.places}`
    const problem = checkText(choice.label, LIMITS.label)
    if (problem) return `: the label of choice "${choice.id}" ${problem}`
  }
}
const choiceLabel = (settings: { choices?: Choice[] }, id: string, locale?: string) =>
  resolveText(choicesOf(settings).find((choice) => choice.id === id)?.label as LocalizedText | undefined, locale) || id
/** The choices come from a collection of the site: see `choiceSources`. The server fills them in, and nothing else is kept with the form. */
const choicesFrom = (value: unknown) => (typeof value === 'string' && isId(value) ? undefined : 'must be the name of a source')
const singleChoice = (name: string): QuestionType<string> => ({
  name, kind: 'choice',
  settings: { choices: checkChoices, choicesFrom },
  parse: (value, settings) =>
    typeof value === 'string' && choicesOf(settings).some(({ id }) => id === value) ? { value } : fail('notAChoice'),
  format: (value, settings, locale) => choiceLabel(settings, value, locale),
})

export interface Address {
  line1: string
  line2?: string
  city: string
  region?: string
  postalCode?: string
  /** Two-letter country code. */
  country: string
}
const ADDRESS_PARTS = ['line1', 'line2', 'city', 'region', 'postalCode', 'country'] as const

export const builtInTypes: readonly QuestionType[] = [
  textType('shortText', LIMITS.shortText),
  textType('longText', LIMITS.longText),
  // The part after the @ has to be a host name and nothing more: no path, port or second address.
  // Dots can't come first, last or twice in a row: mail servers and other services refuse those.
  patternType('email', 'email', 254, (value) => /^(?!\.)(?!.*\.\.)[\p{L}\p{M}\p{N}.!#$%&'*+=?^_`{|}~-]{1,64}(?<!\.)@([\p{L}\p{N}]([\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.)+[\p{L}\p{N}][\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}]$/u.test(value)),
  patternType('phone', 'phone', 40, (value) => /^\+?[\d(). /-]+( ?(x|ext\.?) ?\d+)?$/i.test(value) && /^\d{5,20}$/.test(value.replace(/\D/g, ''))),
  patternType('url', 'url', 2_000, (value) => /^https?:\/\/[^\s]+$/i.test(value) && URL.canParse(value)),
  {
    name: 'number', kind: 'number',
    settings: { min: finite, max: finite, integer: boolean },
    checkSettings: ordered('min', 'max'),
    parse: (value, settings) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('number')
      if (settings.integer && !Number.isInteger(value)) return fail('notWhole')
      if (settings.min !== undefined && value < settings.min) return fail('tooSmall', settings.min)
      if (settings.max !== undefined && value > settings.max) return fail('tooLarge', settings.max)
      return { value }
    },
  },
  {
    // Stars or numbers in a row, always starting at 1.
    name: 'rating', kind: 'number',
    settings: { max: wholeNumber(3, 10), look: oneOf('stars', 'numbers'), lowLabel: shortLabel, highLabel: shortLabel },
    parse: (value, { max = 5 }) =>
      Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max ? { value: value as number } : fail('notAChoice'),
    format: (value, { max = 5 }) => `${value} of ${max}`,
  },
  {
    name: 'date', kind: 'date',
    settings: { min: dateSetting, max: dateSetting },
    checkSettings: ordered('min', 'max'),
    parse: (value, settings) => {
      if (!isDate(value)) return fail('date')
      if (settings.min !== undefined && value < settings.min) return fail('tooEarly', settings.min)
      if (settings.max !== undefined && value > settings.max) return fail('tooLate', settings.max)
      return { value }
    },
  },
  {
    name: 'time', kind: 'date',
    parse: (value) => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? { value } : fail('time')),
  },
  singleChoice('dropdown'),
  singleChoice('radio'),
  {
    name: 'checkboxes', kind: 'choices',
    settings: { choices: checkChoices, choicesFrom, min: wholeNumber(1, LIMITS.choices), max: wholeNumber(1, LIMITS.choices) },
    checkSettings: (settings) => ordered('min', 'max')(settings)
      ?? (settings.choicesFrom === undefined && settings.min > choicesOf(settings).length ? 'min is above the number of choices' : undefined),
    parse: (value, settings) => {
      const known = new Set(choicesOf(settings).map(({ id }) => id))
      if (!Array.isArray(value) || value.some((id) => !known.has(id)) || new Set(value).size !== value.length) return fail('notAChoice')
      if (settings.min !== undefined && value.length < settings.min) return fail('tooFew', settings.min)
      if (settings.max !== undefined && value.length > settings.max) return fail('tooMany', settings.max)
      return { value }
    },
    format: (value: string[], settings, locale) => value.map((id) => choiceLabel(settings, id, locale)).join(', '),
  },
  {
    // One box: consent, or a yes/no question. Left alone, its answer is `false`.
    name: 'checkbox', kind: 'boolean',
    parse: (value) => (typeof value === 'boolean' ? { value } : fail('invalid')),
  },
  {
    name: 'address', kind: 'other',
    parse: (value) => {
      if (!isRecord(value)) return fail('invalid')
      const address: Record<string, string> = {}
      for (const part of ADDRESS_PARTS) {
        const input = own(value, part)
        if (input === undefined || input === null || input === '') continue
        const parsed = text(input, {}, 200)
        if ('error' in parsed) return parsed
        if (parsed.value) address[part] = parsed.value
      }
      if (!address.line1 || !address.city || !address.country) return fail('addressIncomplete')
      return /^[A-Z]{2}$/.test(address.country) ? { value: address } : fail('invalid')
    },
    format: (value: Address) => [value.line1, value.line2, [value.postalCode, value.city].filter(Boolean).join(' '), value.region, value.country].filter(Boolean).join(', '),
  },
  // A heading or a paragraph between questions. The label is the heading, the help text goes under it.
  fileQuestion,
  calculationType(shortLabel),
  { name: 'statement', kind: 'none', settings: { size: oneOf('small', 'medium', 'large'), align: oneOf('start', 'center') }, parse: () => fail('invalid') },
  // For pictures and videos, the label describes them to people who can't see them.
  { name: 'image', kind: 'none', settings: { image: (value) => checkImage(value, () => undefined) }, checkSettings: ({ image }) => (image ? undefined : 'Choose a picture'), parse: () => fail('invalid') },
  { name: 'video', kind: 'none', settings: { url: (value) => (videoSource(value) ? undefined : 'must be a YouTube or Vimeo address, or an .mp4 or .webm file') }, checkSettings: ({ url }) => (url ? undefined : 'Add the address of the video'), parse: () => fail('invalid') },
]

/** The built-in question types plus a site's own. A type of the same name replaces the built-in one. */
export const createQuestionTypes = (custom: readonly QuestionType[] = []): QuestionTypes =>
  new Map([...builtInTypes, ...custom].map((type) => [type.name, type]))

export const defaultQuestionTypes = createQuestionTypes()

/** An answer as people read it. */
export function formatAnswer(type: QuestionType | undefined, value: unknown, settings: Record<string, unknown> = {}, locale?: string): string {
  if (value === undefined || value === null) return ''
  try {
    if (type?.format) return String(type.format(value, settings, locale) ?? '')
  } catch { /* An older answer can have another shape. Showing it plainly is better than losing the response or the inbox. */ }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}
