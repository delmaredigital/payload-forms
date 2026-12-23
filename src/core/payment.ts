import { CALCULATION, round, sourcesOf } from './calculation.js'
import { defaultQuestionTypes } from './questionTypes.js'
import type { AnswerError, Answers, FormDefinition, LocalizedText, Question, QuestionType, QuestionTypes, Rule } from './types.js'
import { isRecord, localeTag, own, resolveText, stableStringify } from './util.js'

/*
 * What someone pays when they send a form. Everything here only works out the
 * amount, the same way in the browser and on the server. Whether it was paid is
 * for the server and the payment service to say.
 */

export interface Payment {
  /** The same price for everyone, such as 25 or 19.9. */
  amount?: number
  /** The whole-number question the price is multiplied by, such as how many people come. */
  times?: string
  /** Instead of `amount`: a calculation, or a number the visitor enters, such as for a donation. */
  amountFrom?: string
  /** Such as `USD`. */
  currency: string
  /** What it is for. Visitors see it on the payment page and on their receipt. */
  description?: LocalizedText
  /** The question whose answer fills in the email address on the payment page. */
  email?: string
  /** Asks for a donation there, instead of a payment. */
  donation?: boolean
  /** How long the payment page stays open and a place is held for it. */
  holdMinutes?: number
}

export const PAYMENT_STATES = ['unpaid', 'processing', 'paid', 'failed', 'partlyRefunded', 'refunded', 'disputed', 'disputeLost'] as const
/** `unpaid` also when someone never finished paying. `processing` while a bank takes its time. */
export type PaymentState = (typeof PAYMENT_STATES)[number]
/** The money is there, or most of it. */
export const isPaid = (state: unknown): boolean => state === 'paid' || state === 'partlyRefunded' || state === 'disputed'
/** They still have to pay. */
export const isOwed = (state: unknown): boolean => state === 'unpaid' || state === 'processing' || state === 'failed'

/** Payment pages can't stay open shorter or longer than this. */
export const HOLD = { min: 30, max: 1440 }

interface Currency { digits: 0 | 2; /** How many of the smallest unit make one, as payment services count. */ units: number; /** The least that can be paid. */ min: number; /** In digits of the smallest unit. */ length: number }
const money = (min: number, more: Partial<Currency> = {}): Currency => ({ digits: 2, units: 100, min, length: 8, ...more })
const whole = (min: number, units = 1): Currency => money(min, { digits: 0, units })
/**
 * The currencies people can pay in, with what docs.stripe.com/currencies says about them. Where it names no
 * smallest amount, Stripe itself refuses what is too little. ISK and UGX have no cents, but are sent as if they did.
 */
const CURRENCIES: Readonly<Record<string, Currency>> = {
  USD: money(0.5), EUR: money(0.5), GBP: money(0.3), CAD: money(0.5), AUD: money(0.5), NZD: money(0.5), CHF: money(0.5), SEK: money(3), NOK: money(3), DKK: money(2.5), PLN: money(2), CZK: money(15), HUF: money(175), RON: money(2),
  JPY: whole(50), KRW: whole(50), HKD: money(4), SGD: money(0.5), MYR: money(2), THB: money(10), PHP: money(0.5), IDR: money(0.5, { length: 12 }), INR: money(0.5, { length: 9 }), AED: money(2), ILS: money(0.5), ZAR: money(0.5),
  BRL: money(0.5), MXN: money(10), ARS: money(0.5), COP: money(0.5, { length: 10 }), CLP: whole(1), PYG: whole(1), ISK: whole(1, 100), UGX: whole(1, 100), VND: whole(1), XAF: whole(1), XOF: whole(1), XPF: whole(1),
}
export const PAYMENT_CURRENCIES: readonly string[] = Object.keys(CURRENCIES)

const exactly = (value: number) => Number(value.toPrecision(15))
/** The amount in the smallest unit, as payment services want it. */
export const toUnits = (amount: number, currency: string): number => { const { digits, units } = own(CURRENCIES, currency)!; return Math.round(exactly(round(amount, digits) * units)) }
export const fromUnits = (amount: number, currency: string): number => exactly(amount / (own(CURRENCIES, currency)?.units ?? 100))
/** The least and the most that can be paid. */
export function paymentLimits(currency: string): { min: number; max: number } {
  const { min, length, units, digits } = own(CURRENCIES, currency) ?? money(0.5)
  const max = (10 ** length - 1) / units
  return { min, max: digits ? exactly(max) : Math.floor(max) }
}

/** An amount as people write it: “$25.00”. */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  const digits = own(CURRENCIES, currency)?.digits
  try {
    return new Intl.NumberFormat(localeTag(locale), { style: 'currency', currency, ...(digits !== undefined && { minimumFractionDigits: digits, maximumFractionDigits: digits }) }).format(amount)
  } catch { return `${amount} ${currency}` }
}

/** A question with the rule of its page, in the order of the form. */
export type Asked = ReadonlyMap<string, { question: Question; page?: Rule }>
const askedIn = (pages: FormDefinition['pages']): Asked => new Map(pages.flatMap(({ questions, showWhen: page }) => questions.map((question) => [question.id, { question, page }] as const)))
const lookedAt = (rule: Rule | undefined): string[] => (Array.isArray(rule?.conditions) ? rule.conditions.map((condition) => condition?.question) : [])

/**
 * The questions the price comes from: what is added up, also through other calculations. With `types`, everything
 * else that decides it too: what shows or hides those questions and their pages, at any depth.
 */
function behindPrice({ amountFrom, times }: Pick<Payment, 'amountFrom' | 'times'>, asked: Asked, types?: QuestionTypes): Map<string, Question> {
  const found = new Map<string, Question>()
  const visit = (id: string) => {
    const at = found.has(id) ? undefined : asked.get(id)
    if (!at) return
    const { question, page } = at
    found.set(id, question)
    sourcesOf(question).forEach(visit)
    if (!types) return
    [...lookedAt(question.showWhen), ...lookedAt(page)].forEach(visit)
    // An extension can work something out from any answer, and only its own code knows which.
    if (question.type !== CALCULATION && types.get(question.type)?.compute) for (const before of asked.keys()) { if (before === id) break; visit(before) }
  }
  const start = amountFrom ?? times
  if (start !== undefined) visit(start)
  return found
}
/** The questions whose answers are added up to the price, by their id. */
export const pricedBy = ({ payment, pages }: Pick<FormDefinition, 'payment' | 'pages'>): ReadonlyMap<string, Question> => (payment ? behindPrice(payment, askedIn(pages)) : new Map())
/** A link can answer a hidden question, so none may decide a price. What the form works out itself is as safe as what it comes from. */
const linkable = (payment: Pick<Payment, 'amountFrom' | 'times'>, asked: Asked, types: QuestionTypes): Question[] =>
  [...behindPrice(payment, asked, types).values()].filter(({ type, hidden }) => hidden && !types.get(type)?.compute)
/** The hidden questions that anyone could change the price with. */
export const hiddenBehindPrice = ({ payment, pages }: Pick<FormDefinition, 'payment' | 'pages'>, types: QuestionTypes = defaultQuestionTypes): Question[] => (payment ? linkable(payment, askedIn(pages), types) : [])

/**
 * Number questions that count toward the price while nobody has said what they take. Then 0.02 people would pay for
 * 0.02 people, and 0 nothing. What an amount is rounded to is up to its currency, so there only the lowest matters.
 */
const loose = (payment: Pick<Payment, 'amountFrom' | 'times'>, asked: Asked) => [...behindPrice(payment, asked).values()].flatMap((question): { question: Question; needs: 'min' | 'integer' }[] => {
  const { id, type, settings } = question
  if (type !== 'number') return []
  // MongoDB can give back null for what was left out.
  const { min, integer } = settings ?? {}
  if (typeof min !== 'number' || min < 0) return [{ question, needs: 'min' }]
  return typeof integer === 'boolean' || id === payment.amountFrom ? [] : [{ question, needs: 'integer' }]
})
/** The questions that keep a form from taking any responses, because someone could choose their own price with them. */
export const openBehindPrice = (form: Pick<FormDefinition, 'payment' | 'pages'>, types: QuestionTypes = defaultQuestionTypes): Question[] =>
  (form.payment ? [...hiddenBehindPrice(form, types), ...loose(form.payment, askedIn(form.pages)).map(({ question }) => question)] : [])

export interface Due { amount: number; currency: string }
/** What these answers cost, why that can't be paid, or undefined when there is nothing to pay. Expects checked answers. */
export function paymentDue({ payment }: Pick<FormDefinition, 'payment'>, answers: Answers): Due | { question?: string; error: AnswerError } | undefined {
  const currency = payment && own(CURRENCIES, payment.currency)
  if (!payment || !currency) return
  const { amountFrom, times } = payment
  const given = amountFrom === undefined ? payment.amount : own(answers, amountFrom)
  // Someone who wasn't asked how many they are comes alone.
  const by = times === undefined || amountFrom !== undefined ? 1 : own(answers, times) ?? 1
  if (typeof given !== 'number' || typeof by !== 'number') return
  const amount = round(exactly(given * by), currency.digits)
  if (!(amount > 0)) return
  const { min, max } = paymentLimits(payment.currency)
  const question = amountFrom ?? times
  const refuse = (code: string, limit: number) => ({ ...(question !== undefined && { question }), error: { code, limit: `${payment.currency} ${limit}` } })
  if (amount < min) return refuse('amountTooSmall', min)
  if (amount > max) return refuse('amountTooLarge', max)
  return { amount, currency: payment.currency }
}

/**
 * Everything that decides what someone pays, also what shows or hides the questions it comes from. Two versions
 * of a form with the same one ask the same price for the same answers.
 */
export function priceBasis({ payment, pages }: Pick<FormDefinition, 'payment' | 'pages'>, types: QuestionTypes = defaultQuestionTypes): string {
  if (!payment) return ''
  const asked = askedIn(pages)
  const found = Object.fromEntries([...behindPrice(payment, asked, types).keys()].map((id) => [id, asked.get(id)]))
  return stableStringify({ payment, found })
}

interface Source { type: QuestionType; settings: Record<string, unknown>; restricted: boolean; question: Question; page?: Rule }
/** Everything that keeps a payment from working, with the place it belongs to. `checkText` says what is wrong with a text. */
export function paymentProblems(input: unknown, questions: ReadonlyMap<string, Source>, types: QuestionTypes, checkText: (value: unknown) => string | undefined): [key: string, message: string, /** Of the question to change, if it isn't something about the payment itself. */ question?: string][] {
  if (!isRecord(input)) return [['', 'The payment is not valid.']]
  const problems: [string, string, string?][] = []
  const nameOf = ({ id, label }: Question) => (typeof label === 'string' || isRecord(label) ? String(resolveText(label, 'en')) : '').trim() || id
  const { amount, times, amountFrom, currency, description, email, donation, holdMinutes } = input
  for (const key of Object.keys(input)) if (!['amount', 'times', 'amountFrom', 'currency', 'description', 'email', 'donation', 'holdMinutes'].includes(key)) problems.push([key, `Unknown property "${key}".`])
  const known = typeof currency === 'string' ? own(CURRENCIES, currency) : undefined
  if (!known) problems.push(['currency', 'Choose a currency that people can pay in.'])
  /** A question that decides what someone pays. */
  const from = (key: string, id: unknown, gone: string) => {
    const source = typeof id === 'string' ? questions.get(id) : undefined
    if (!source || source.type.kind !== 'number' || source.type.name === 'rating') return void problems.push([key, gone])
    if (source.restricted) problems.push([key, 'The price can’t come from an answer that only some people may see, because everyone who sees responses sees what was paid.'])
    const open = linkable({ amountFrom: id as string }, questions, types)
    for (const hidden of open) {
      problems.push([key, `The price depends on the hidden question “${nameOf(hidden)}”, which anyone can fill in with a link. Show that question to visitors, or take it out of the price and out of the rules it depends on.`])
    }
    if (source.question.hidden && !open.length) problems.push([key, 'The price can’t come from a hidden question, because visitors have to see what they pay.'])
    return source
  }
  if (amountFrom !== undefined) {
    if (amount !== undefined || times !== undefined) problems.push(['amountFrom', 'The payment is not valid.'])
    const source = from('amountFrom', amountFrom, 'The question that says how much to pay is gone. Choose another one.')
    if (source) for (const { question, needs } of loose({ amountFrom: amountFrom as string }, questions)) problems.push(['amountFrom', needs === 'min'
      ? `The question “${nameOf(question)}” counts toward the price, so it needs a lowest number of 0 or more.`
      : `The question “${nameOf(question)}” counts toward the price. Choose whether it takes whole numbers only or decimals too.`, question.id])
    if (source?.type.name === CALCULATION && source.settings.currency !== undefined && source.settings.currency !== currency) problems.push(['currency', 'The payment and the calculation it comes from need the same currency.'])
  } else if (amount === undefined) problems.push(['amount', 'Say how much people pay.'])
  else if (known) {
    const { min, max } = paymentLimits(currency as string)
    const say = (value: number) => formatMoney(value, currency as string, 'en')
    if (typeof amount !== 'number' || !(amount >= min && amount <= max)) problems.push(['amount', `The price has to be from ${say(min)} to ${say(max)}.`])
    else if (round(amount, known.digits) !== amount) problems.push(['amount', 'The price has more digits after the point than the currency.'])
  }
  if (times !== undefined && amountFrom === undefined) {
    const source = from('times', times, 'The question that the price is multiplied by is gone. Choose another one.')
    if (source && (source.settings.integer !== true || typeof source.settings.min !== 'number' || source.settings.min < 1)) problems.push(['times', 'The question that the price is multiplied by must ask for a whole number of 1 or more.'])
  }
  if (checkText(description)) problems.push(['description', 'Write what the payment is for. Visitors see it on the payment page.'])
  if (email !== undefined) {
    const source = typeof email === 'string' ? questions.get(email) : undefined
    if (source?.type.name !== 'email') problems.push(['email', 'The question with the email address for the payment page is gone. Choose another one.'])
    else if (source.restricted) problems.push(['email', 'The payment page can’t use an email address that only some people may see.'])
  }
  if (donation !== undefined && typeof donation !== 'boolean') problems.push(['donation', 'The payment is not valid.'])
  if (holdMinutes !== undefined && !(Number.isInteger(holdMinutes) && (holdMinutes as number) >= HOLD.min && (holdMinutes as number) <= HOLD.max)) problems.push(['holdMinutes', 'A payment page can stay open from 30 minutes to 24 hours.'])
  return problems
}
