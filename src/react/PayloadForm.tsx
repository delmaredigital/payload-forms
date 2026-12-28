'use client'

import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ComponentType, type CSSProperties, type FormEvent } from 'react'
import {
  answersFrom, checkAnswers, computedIn, createQuestionTypes, evaluateForm, fileEnding, FORM_POOL, formatMoney, getSteps, givenIn, missingTypes, movedIn, paymentDue, placesFor, resolveText, sourcedQuestions, seeLabel, shownIn, withoutHidden,
  type AnswerCheck, type AnswerError, type Answers, type Evaluation, type FormDefinition, type Given, type LocalizedText, type QuestionType, type Shown,
} from '../core/index.js'
import { goneFromLink } from '../core/prefill.js'
import { SiteExtensions, SiteLanguages, withVisitorExtensions, type VisitorExtension } from './extensions.js'
import type { FieldProps, FormContext } from './fields.js'
import type { UploadFile } from './FileField.js'
import { Boundary } from './Boundary.js'
import { createProgress } from './progress.js'
import { endReturn, fromStored, takeReturn, toStored, type PaymentStart, type PaymentToMake } from './returning.js'
import { DoneAction, Frame, Screen, StepView } from './stage.js'
import { createTexts, textsFor, type Languages } from './texts.js'

export interface FormToShow {
  id: string | number
  version: number
  definition: FormDefinition
  maxFileBytes?: number
  /** Which `answerChecks` the answers have to pass, by question id. */
  checks?: Record<string, string[]>
  /** What is full, and how many places are left if the form shows it. `form` is the form itself, `question:choice` a choice. */
  places?: { full: string[]; left?: Record<string, number> }
  /** For forms that ask for money. With `test`, no real money moves. */
  payment?: { test: boolean }
  /** It takes no new answers. Someone who comes back from paying still sees how that went. */
  closed?: true
  /** The form tells the server how far visitors get, as plain numbers. */
  insights?: true
}
export interface SendBody { version: number; key: string; answers: Answers; /** The choices from a collection, as the visitor saw them. */ shown?: Shown; locale?: string; token?: string; trap?: string; /** Where to come back to after paying. */ page?: string; /** This visit is in the form's insights. */ counted?: true }
export type SendResult = { ok: true; booking?: 'confirmed' | 'waiting'; payment?: PaymentToMake } | { ok: false; error: string; answers?: Record<string, AnswerError>; /** Shown to the visitor instead of the usual text. */ message?: string }

export interface PayloadFormProps {
  /** What `getLiveForm()` or `GET /api/forms/:id/live` returned. */
  form: FormToShow
  /** The language to show, such as `de`. */
  locale?: string
  fallbackLocale?: string
  /** The words of the form itself in more languages, such as `{ de }`. Better given once, to a `FormsProvider` around your site. */
  languages?: Languages
  /** Your own words, by the keys of `defaultTexts`. They count more than `languages`. */
  messages?: Record<string, string>
  /** The visitor's part of the extensions you gave the plugin. Better given once, to a `FormsProvider` around your site. */
  extensions?: readonly VisitorExtension[]
  /** The same question types you gave the plugin. */
  questionTypes?: readonly QuestionType[]
  /** How to show your own question types, or to replace a built-in one, by type name. */
  components?: Record<string, ComponentType<FieldProps>>
  /** The same `answerChecks` you gave the plugin. Without them, visitors hear about a problem only when they send the form. */
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  /** More fonts, by the name used in the form: `{ brand: '"Inter", sans-serif' }`. */
  fonts?: Record<string, string>
  /** Where Payload runs, when it isn't the same site, such as `https://cms.example.com`. */
  serverURL?: string
  /** Payload's API route and the slug of the forms collection. Default: `/api/forms`. */
  path?: string
  /** Gets a spam check token, such as Turnstile's, right before sending. Called for each file too, and needs a new token every time. */
  getToken?: (sending: 'response' | 'file') => string | undefined | Promise<string | undefined>
  /** Runs once the answers are stored. `booking` says whether someone has a place, on forms that can be full. `payment` is what they still have to pay. */
  onSent?: (answers: Answers, result: { booking?: 'confirmed' | 'waiting'; payment?: { amount: number; currency: string } }) => void
  /** Runs when someone is back from the payment page and the money has arrived. It can come later or never, so do what matters on your server. */
  onPaid?: (payment: { amount: number; currency: string; test: boolean }) => void
  /** Fills the window, for a page that is only this form. */
  fullPage?: boolean
  /**
   * Answers your page already knows, by the names the questions have in links: `{ course: 'bread' }`.
   * They count more than the link. Visitors can change them, also of hidden questions, so check on your server what matters.
   */
  fill?: Given
  /** Keeps answers in this browser tab until they're sent, so a reload loses nothing. Default: true. */
  remember?: boolean
  /** Set to false to load `@delmaredigital/payload-forms/styles.css` yourself. */
  styles?: boolean
  className?: string
  /**
   * Fits the form into your page. The form's colors and spacing are CSS variables, so they can follow
   * your own, also in dark mode: `{ '--pf-bg': 'transparent', '--pf-text': 'var(--foreground)' }`.
   */
  style?: FormStyle
  /** Replaces sending. The builder uses it to test a form without storing anything. */
  send?: (body: SendBody) => Promise<SendResult>
  /** The builder's test: there is no live form to ask. @internal */
  isTest?: boolean
  /** Replaces sending files. */
  upload?: UploadFile
  /** Told after every change, with what the visitor sees now. */
  onChange?: (values: Answers, evaluation: Evaluation) => void
}

export type FormStyle = CSSProperties & Partial<Record<
  | '--pf-bg' | '--pf-text' | '--pf-muted' | '--pf-line' | '--pf-soft' | '--pf-field' | '--pf-accent' | '--pf-on-accent' | '--pf-mark' | '--pf-error'
  | '--pf-heading-font' | '--pf-body-font' | '--pf-radius' | '--pf-button-radius' | '--pf-space-block' | '--pf-space-inline' | '--pf-width', string>>

// Forms that ask for no money never load it.
const loadPayment = async () => ({ default: (await import('./Payment.js')).PaymentView })
const PaymentView = lazy(loadPayment)

/** Nobody can send it anymore, not even to wait. */
const isFull = ({ places, definition }: FormToShow) => Boolean(places?.full.includes(FORM_POOL)) && !definition.places?.waitingList
const FULL = new Set(['choiceFull', 'placesLeft', 'notEnoughPlaces'])
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
const SEND_ERRORS: Record<string, string> = {
  tooManyRequests: 'sendTooMany', verificationFailed: 'sendRefused', notAllowed: 'sendNotAllowed', tooLarge: 'sendTooLarge', formChanged: 'formUpdated',
}
/** Codes a visitor can do something about. Everything else is "try again". */
const FILE_ERRORS: Record<string, string> = { tooManyRequests: 'fileTooOften', formChanged: 'formChanged' }
/**
 * Gets a form, with the visitor's session: some forms need one. A site that
 * lets every domain in doesn't take sessions from them, so then without.
 */
export async function fetchLive(url: string, signal?: AbortSignal): Promise<Response> {
  const init = { cache: 'no-store', signal } as const
  try {
    return await fetch(url, { ...init, credentials: 'include' })
  } catch (error) {
    if (signal?.aborted) throw error
    return fetch(url, init)
  }
}
async function sendFile(url: string, version: number, file: File, question: string, token?: string): ReturnType<UploadFile> {
  const query = new URLSearchParams({ version: String(version), question, ending: fileEnding(file.name) })
  const response = await fetch(`${url}?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(token && { 'X-Form-Token': token }) }, body: file })
  const result = (await response.json()) as { ok: boolean; file?: string; error?: string; problem?: AnswerError }
  return result.ok && result.file ? { file: result.file } : { error: result.problem ?? { code: FILE_ERRORS[result.error ?? ''] ?? 'fileFailed' } }
}
type Place = 'pay' | 'returning' | 'welcome' | 'closed' | 'gone' | 'full' | 'done' | 'waiting' | number

/** A published form, ready to fill in. */
export function PayloadForm({ extensions, languages: own, ...props }: PayloadFormProps) {
  const { form, serverURL = '', path = '/api/forms', questionTypes, components, answerChecks, fonts, locale } = props
  const site = useContext(SiteExtensions)
  const siteLanguages = useContext(SiteLanguages)
  const languages = own ?? siteLanguages
  const messages = useMemo(() => ({ ...textsFor(languages, locale), ...props.messages }), [languages, locale, props.messages])
  const added = useMemo(
    () => withVisitorExtensions([...site.filter(({ name }) => !extensions?.some((own) => own.name === name)), ...(extensions ?? [])], { questionTypes, components, answerChecks, fonts, messages }),
    [site, extensions, questionTypes, components, answerChecks, fonts, messages],
  )
  const missing = useMemo(() => missingTypes(form.definition, createQuestionTypes(added.questionTypes)).join(', '), [form.definition, added.questionTypes])
  useEffect(() => { if (missing) console.error(`[payload-forms] This form can’t be shown, because these question types are missing: ${missing}. Pass them with \`questionTypes\`, or give their extension to a FormsProvider.`) }, [missing])
  if (missing) return <p role="status">{createTexts(added.messages)('loadFailed')}</p>
  // Another form starts from the beginning: answers, step and errors belong to one form.
  return <LiveForm key={`${serverURL}${path}/${form.id}`} {...props} {...added} />
}

function LiveForm(props: Omit<PayloadFormProps, 'extensions' | 'languages'>) {
  const {
    form, locale, fallbackLocale, messages, questionTypes, components, answerChecks, fonts, serverURL = '', path = '/api/forms',
    getToken, onSent, fullPage, remember = true, styles, className, style, send, isTest, upload, onChange, onPaid, fill,
  } = props
  // Replaced when the form changes while someone is filling it in.
  const [updated, setUpdated] = useState<FormToShow>()
  const live = updated && updated.id === form.id && updated.version >= form.version ? updated : form
  const { definition } = live
  const types = useMemo(() => createQuestionTypes(questionTypes), [questionTypes])
  const tokenFor = useRef(getToken)
  tokenFor.current = getToken
  // One after the other: a spam check usually makes one token at a time.
  const fileTokens = useRef<Promise<unknown>>(Promise.resolve())
  const context = useMemo<FormContext>(() => ({
    locale, fallbackLocale, messages, types, components, origin: serverURL, texts: createTexts(messages), maxFileBytes: live.maxFileBytes, places: live.places, waitingList: definition.places?.waitingList,
    upload: upload ?? (async (file, question) => {
      const token = fileTokens.current.catch(() => {}).then(() => tokenFor.current?.('file'))
      fileTokens.current = token
      const sendTo = async (version: number) => sendFile(`${serverURL}${path}/${live.id}/files`, version, file, question.id, await token)
      const result = await sendTo(live.version)
      if (!('error' in result) || result.error.code !== 'formChanged') return result
      // The form is too old to be sent at all. Take over the new one, or the visitor could never go on.
      const next = await load.current()
      if (!next) { go(why.current); return { error: { code: 'fileFailed' } } }
      const again = await sendTo(next.version)
      return 'error' in again && again.error.code === 'formChanged' ? { error: { code: 'fileFailed' } } : again
    }),
  }), [locale, fallbackLocale, messages, types, components, serverURL, path, live, upload])
  const { texts } = context
  const read = (text: FormDefinition['submitLabel'], fallback: string) => resolveText(text, locale, fallbackLocale) || fallback
  /** Loads the form as it is now. Undefined when they can't go on with it. */
  const why = useRef<'closed' | 'gone'>('closed')
  const load = useRef<() => Promise<FormToShow | undefined>>(async () => undefined)
  load.current = async () => {
    why.current = 'closed'
    const response = await fetchLive(`${serverURL}${path}/${form.id}/live`)
    if (!response.ok) return
    const next = (await response.json()) as FormToShow
    // Someone published a kind of question this page, loaded before, knows nothing about.
    if (missingTypes(next.definition, types).length) return
    // The new form may listen to more of the link.
    const answers = { ...answersFrom(next.definition, types, given.current(next.definition)), ...newest.current }
    const { questions } = evaluateForm(next.definition, answers, types)
    // Nobody could pick something else there, and without it they would sign up for nothing.
    const hidden = new Set(next.definition.pages.flatMap((page) => page.questions.filter((question) => question.hidden).map(({ id }) => id)))
    if ([...movedIn(next.definition, answers)].some(([id, { code }]) => code === 'choiceGone' && hidden.has(id) && questions.has(id))) { why.current = 'gone'; return }
    setUpdated(next)
    change(answers, next.definition)
    return next
  }

  /** What the page knows is there from the start, also on the server. The link follows in the browser. */
  const [values, setValues] = useState<Answers>(() => answersFrom(definition, types, fill ?? {}))
  const given = useRef<(form: FormDefinition) => Given>(() => ({}))
  /** The last link that said something about this form. Pages often take the rest off the address afterwards. */
  const linked = useRef('')
  given.current = (form) => {
    if (isTest) return { ...fill }
    if (Object.keys(givenIn(form, location.search)).length) linked.current = location.search
    return { ...givenIn(form, linked.current), ...fill }
  }
  // Many sites go to another link without loading the page again, and not all of them render this form anew.
  const [, look] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const { navigation } = window as { navigation?: EventTarget }
    let here = true
    // Next.js changes the address while React is putting a page in place, and nothing may ask for a render during that.
    const later = () => queueMicrotask(() => { if (here) look() })
    navigation?.addEventListener('currententrychange', later)
    addEventListener('popstate', later)
    return () => { here = false; navigation?.removeEventListener('currententrychange', later); removeEventListener('popstate', later) }
  }, [])
  const link = typeof location === 'undefined' ? '' : location.search
  /** Newer than `values` while several changes arrive before the next render. */
  const newest = useRef<Answers>(values)
  const see = (label: LocalizedText) => seeLabel(label, locale, fallbackLocale)
  /** What they saw of each choice they picked from a collection. Another text only counts once they were told. */
  const saw = useRef<Shown | undefined>(undefined)
  saw.current ??= shownIn(definition, values, undefined, see)
  const change = (next: Answers, form = definition) => {
    // They never see those of a hidden question.
    const hidden = new Set(form.pages.flatMap(({ questions }) => questions.filter((question) => question.hidden).map(({ id }) => id)))
    saw.current = shownIn(form, next, Object.fromEntries(Object.entries(saw.current ?? {}).filter(([id]) => !hidden.has(id))), see)
    newest.current = next
    setValues(next)
  }
  const [place, setPlace] = useState<Place>(form.closed ? (isTest || send ? 'closed' : 'returning') : isFull(form) ? 'full' : definition.welcome ? 'welcome' : 0)
  const [errors, setErrors] = useState<Record<string, AnswerError>>({})
  const [notice, setNotice] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const key = useRef('')
  /** The answers the key was used for. */
  const sentAs = useRef('')
  /** The payment of what was sent last, also from before a reload. */
  const [paying, setPaying] = useState<PaymentStart>()
  const payToken = useRef('')
  const thanked = useRef(false)
  /** Whether the answers behind it are still here. */
  const [kept, setKept] = useState(false)
  const stepRef = useRef<HTMLDivElement>(null)
  const trapRef = useRef<HTMLInputElement>(null)
  /** What to focus after the next render. Nothing on load: the form may sit far down the page. */
  const focusNext = useRef<'step' | 'error' | undefined>(undefined)

  const seen = useMemo(() => evaluateForm(definition, values, types, checkAnswers(live.checks, answerChecks)), [definition, values, types, live.checks, answerChecks])
  const shown = useMemo(() => ({ ...values, ...computedIn(definition, seen.answers, types) }), [definition, values, seen, types])
  /** Questions they could pick something in, or did. Those stay when nothing is on offer anymore, to say so and because the pages behind them would move up. */
  const offeredOnce = useRef(new Set<string>())
  const keep = (form: FormDefinition, { questions }: Pick<Evaluation, 'questions'>): ReadonlySet<string> => {
    for (const { id, settings } of sourcedQuestions(form)) if ((questions.has(id) && (settings as { choices?: unknown[] }).choices?.length) || newest.current[id] !== undefined) offeredOnce.current.add(id)
    return offeredOnce.current
  }
  const steps = useMemo(() => getSteps(definition, seen, keep(definition, seen)), [definition, seen])
  const index = typeof place === 'number' ? Math.min(place, Math.max(steps.length - 1, 0)) : 0
  const step = steps[index]
  const isLast = index >= steps.length - 1
  // The form itself, and what a hidden question picked: nobody could pick something else there.
  const pools = [FORM_POOL, ...placesFor({ ...definition, pages: definition.pages.map((page) => ({ ...page, questions: page.questions.filter(({ hidden }) => hidden) })) }, seen.answers, types).picks]
  const full = pools.some((pool) => live.places?.full.includes(pool))

  const storageKey = `payload-forms:${serverURL}${path}/${form.id}`
  /** What the link and the page said, so that a reload keeps what the visitor changed since. */
  const said = useRef('')
  const store = useCallback((next?: Answers) => {
    if (!remember) return
    // Private windows and full storage throw. The form works without it.
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify({ values: next, key: key.current, sent: sentAs.current, said: said.current, shown: saw.current }))
      else sessionStorage.removeItem(storageKey)
    } catch { /* see above */ }
  }, [remember, storageKey])
  const paymentKey = `${storageKey}:payment`
  const storePayment = useCallback((payment?: PaymentStart) => {
    if (!remember) return
    try { if (payment) sessionStorage.setItem(paymentKey, toStored(payment)); else sessionStorage.removeItem(paymentKey) } catch { /* see above */ }
  }, [remember, paymentKey])
  // Before anyone needs it, so that sending the form goes straight on to the payment page.
  const asksForMoney = Boolean(definition.payment)
  useEffect(() => { if (asksForMoney) void loadPayment().catch(() => undefined) }, [asksForMoney])
  useEffect(() => {
    if (isTest || send) return
    let item: string | null = null
    if (remember) try { item = sessionStorage.getItem(paymentKey) } catch { /* see above */ }
    const stored = item ? fromStored(item) : undefined
    const back = takeReturn(form.id, form.closed)
    const start = back ?? stored
    if (!start) return void (form.closed && setPlace('closed'))
    if (start.token === payToken.current && !back?.returned) return
    payToken.current = start.token
    // Another response than the one from this tab, such as from an email.
    setKept(start.token === stored?.token)
    storePayment(start)
    setPaying(start)
    setPlace('pay')
  // The address counts, however the page got there.
  }, [paymentKey, link.includes('pf-payment=')])
  const filled = JSON.stringify(fill ?? {})
  /** What the link names that isn't offered (anymore), by question. */
  const [notOffered, setNotOffered] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const now = given.current(definition)
    const gone = goneFromLink(definition, types, now)
    setNotOffered((old) => (old.size === gone.size && [...gone].every((id) => old.has(id)) ? old : gone))
    const answers = answersFrom(definition, types, now)
    const before = said.current
    said.current = JSON.stringify(now)
    let saved: { values?: Answers; key?: string; sent?: string; said?: string; shown?: Shown } | null = null
    if (remember) try { saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') } catch { /* see above */ }
    if (saved?.values && typeof saved.values === 'object') {
      key.current = saved.key ?? ''
      // Without the old key, answers changed since would look like the ones already sent.
      sentAs.current = saved.sent ?? ''
      // Something else can be on offer after a reload.
      saw.current = saved.shown
      change(saved.said === said.current ? saved.values : { ...withoutHidden(definition, saved.values), ...answers })
    } else if (before !== said.current) change({ ...withoutHidden(definition, newest.current), ...answers })
  // Not for a form that was published meanwhile: that would take back what the visitor changed.
  }, [remember, storageKey, filled, link])
  // Nobody could see or change it there, so they would sign up for nothing, or for less than the link says.
  const lost = definition.pages.some(({ questions }) => questions.some(({ id, hidden }) => hidden && seen.questions.has(id) && (notOffered.has(id) || movedIn(definition, values, saw.current).get(id)?.code === 'choiceGone')))

  // Only for new answers or a new form: a parent that keeps the result in its state would otherwise render forever.
  const latest = useRef({ onChange, seen })
  latest.current = { onChange, seen }
  useEffect(() => latest.current.onChange?.(values, latest.current.seen), [values, definition])

  useEffect(() => {
    const wanted = focusNext.current
    if (!wanted) return
    focusNext.current = undefined
    const root = stepRef.current
    if (!root) return
    const field = root.querySelector<HTMLElement>(wanted === 'error'
      ? '[aria-invalid=true]:is(input,select,textarea),fieldset[aria-invalid=true] :is(input,select,textarea)' : ':is(input,select,textarea):not([tabindex="-1"])')
    const target = wanted === 'error' || definition.design?.display === 'question' ? field ?? root : root
    target.focus({ preventScroll: true })
    // The question, not only its control, so the label stays in view.
    const visible = (target === root ? root : target.closest('.pf__item') ?? target) as HTMLElement
    const { top, bottom } = visible.getBoundingClientRect()
    if (top < 0 || bottom > innerHeight) visible.scrollIntoView({ block: bottom - top > innerHeight ? 'start' : 'center' })
  })

  const go = (next: Place) => {
    setPlace(next)
    setNotice('')
    focusNext.current = 'step'
  }
  const [progress] = useState(createProgress)
  // With a `send` of its own, nobody here would know who sent the form. The builder's test has one.
  const tell = (news: Parameters<typeof progress.tell>[3]) => { if (live.insights && !send && !isTest) progress.tell(`${serverURL}${path}/${form.id}/progress`, live.version, ['welcome', ...definition.pages.map(({ id }) => id)], news) }
  const reached = place === 'welcome' ? place : typeof place === 'number' ? step?.page.id : undefined
  useEffect(() => tell({ page: reached }), [reached])
  const answer = (id: string, value: unknown) => {
    // What is on its way can't be changed anymore, and a change would be lost when it arrives.
    if (busy.current) return
    tell({ started: true })
    const now = typeof value === 'function' ? (value as (current: unknown) => unknown)(newest.current[id]) : value
    const next = { ...newest.current, [id]: now }
    if (now === undefined || now === '') delete next[id]
    change(next)
    store(next)
    // Not from this render: a file can arrive long after the error came up.
    setErrors((all) => { if (!all[id]) return all; const { [id]: _, ...rest } = all; return rest })
  }
  const showErrors = (found: Record<string, AnswerError>, form = steps) => {
    setErrors(found)
    const at = form.findIndex(({ questions }) => questions.some(({ id }) => found[id]))
    if (at >= 0) setPlace(at)
    focusNext.current = 'error'
    return at >= 0
  }

  /** What changed about their picks since they saw them, as errors. */
  const movedFor = (form: FormDefinition): Record<string, AnswerError> => Object.fromEntries([...movedIn(form, newest.current, saw.current)].map(([id, { code }]) => [id, { code }]))
  // Told where they picked it, whenever they get there: after a reload, or when the form changed while they were on another page.
  useEffect(() => {
    if (typeof place !== 'number' || !step) return
    const moved = [...movedIn(definition, newest.current, saw.current)].filter(([id]) => step.questions.some((question) => question.id === id) && !FULL.has(errors[id]?.code ?? ''))
    if (!moved.length) return
    const next = { ...newest.current }
    for (const [id, what] of moved) {
      if (what.code === 'choiceChanged') continue
      if ('left' in what) next[id] = what.left
      else delete next[id]
    }
    const told = new Set(moved.map(([id]) => id))
    saw.current = Object.fromEntries(Object.entries(saw.current ?? {}).filter(([id]) => !told.has(id)))
    change(next)
    store(next)
    setErrors((all) => ({ ...all, ...Object.fromEntries(moved.map(([id, { code }]) => [id, { code }])) }))
  }, [place, step, definition, values, errors])

  const post = async (body: SendBody): Promise<SendResult> => {
    const response = await fetch(`${serverURL}${path}/${form.id}/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return (await response.json()) as SendResult
  }
  /** Takes over a change that was published in the meantime. Answers stay, by question id. */
  const refresh = async (): Promise<'gone' | 'told' | 'changed'> => {
    const next = await load.current()
    if (!next) return 'gone'
    const evaluation = evaluateForm(next.definition, newest.current, types, checkAnswers(next.checks, answerChecks))
    const [form, moved] = [getSteps(next.definition, evaluation, keep(next.definition, evaluation)), movedFor(next.definition)]
    // What happened says more than that an answer can't be used.
    return showErrors({ ...evaluation.errors, ...moved }, form) && form.some(({ questions }) => questions.some(({ id }) => moved[id])) ? 'told' : 'changed'
  }

  const submit = async (seen: Evaluation) => {
    // Also what they haven't been back to since it changed.
    const wrong = { ...seen.errors, ...movedFor(definition) }
    if (Object.keys(wrong).length && showErrors(wrong)) return
    setSending(true)
    busy.current = true
    const focused = document.activeElement as HTMLElement | null
    setNotice('')
    // As typed: the server reads them itself, and a question type may turn what it reads into something else.
    const answers = Object.fromEntries(Object.keys(seen.answers).map((id) => [id, values[id]]))
    // A retry with the same answers keeps its key, so it is stored once. Corrected answers must never pass as already sent.
    const snapshot = JSON.stringify(answers)
    const shown = shownIn(definition, answers, saw.current, see)
    if (!key.current || sentAs.current !== snapshot) key.current = newKey()
    sentAs.current = snapshot
    store(values)
    try {
      const token = await getToken?.('response')
      const result = await (send ?? post)({
        version: live.version, key: key.current, answers, ...(shown && { shown }), ...(locale && { locale }), ...(token && { token }),
        ...(definition.payment && !isTest && { page: location.href }), ...(trapRef.current?.value && { trap: trapRef.current.value }), ...(!send && progress.isCounted() && { counted: true as const }),
      })
      const owed = result.ok ? result.payment : undefined
      const due = isTest && result.ok ? paymentDue(definition, seen.answers) : undefined
      if (due && 'amount' in due) {
        setPaying({ token: '', status: { ...due, token: '', state: 'unpaid' } })
        go('pay')
      } else if (owed && owed.state !== 'waiting' && result.ok) {
        // Everything stays, in case they come back to change something.
        payToken.current = owed.token
        storePayment(owed)
        setKept(true)
        setPaying({ token: owed.token, status: owed, leaving: true })
        go('pay')
        onSent?.(seen.answers, { ...(result.booking && { booking: result.booking }), payment: { amount: owed.amount, currency: owed.currency } })
      } else if (result.ok) {
        key.current = ''
        store()
        sentAs.current = ''
        change({})
        setErrors({})
        go(result.booking === 'waiting' ? 'waiting' : 'done')
        onSent?.(seen.answers, { ...(result.booking && { booking: result.booking }) })
      } else if (result.error === 'closed' || result.error === 'notFound') go('closed')
      else if (result.error === 'full' || (result.answers && definition.pages.some(({ questions }) => questions.some(({ id, hidden }) => hidden && FULL.has(result.answers![id]?.code ?? ''))))) go('full')
      else if (result.error === 'invalidAnswers' && result.answers && showErrors(result.answers)) {
        // Shown at the question. What else is full by now shows at the choices.
        if (!isTest && Object.values(result.answers).some(({ code }) => FULL.has(code))) await load.current().catch(() => undefined)
      }
      else {
        const now = result.error === 'formChanged' ? await refresh() : undefined
        if (now === 'gone') return go(why.current)
        // It says so at the question.
        if (now === 'told') return
        setNotice(result.message ?? texts(SEND_ERRORS[result.error] ?? 'sendFailed'))
      }
    } catch {
      setNotice(texts(navigator.onLine === false ? 'sendOffline' : 'sendFailed'))
    } finally {
      setSending(false)
      busy.current = false
      // The questions can't be used while sending, which takes the focus away.
      if (!focusNext.current) requestAnimationFrame(() => { if (document.activeElement === document.body && focused?.isConnected) focused.focus() })
    }
  }

  const advance = async (event: FormEvent) => {
    event.preventDefault()
    if (busy.current || !step) return
    // Not every form has something that must be answered.
    tell({ started: true })
    const errorsIn = ({ errors }: Evaluation) => Object.fromEntries(step.questions.flatMap(({ id }) => (errors[id] ? [[id, errors[id]]] : [])))
    let now = seen
    let found = errorsIn(now)
    let last = isLast
    // What an answer is used for can change without a new version of the form. Nobody should be stopped by a check that is gone.
    if (Object.keys(found).length && !isTest && live.checks && !Object.keys(errorsIn(evaluateForm(definition, values, types))).length) {
      busy.current = true
      setSending(true)
      const next = await load.current().catch(() => undefined)
      busy.current = false
      setSending(false)
      if (next && next.version !== live.version) {
        const evaluation = evaluateForm(next.definition, newest.current, types, checkAnswers(next.checks, answerChecks))
        showErrors(evaluation.errors, getSteps(next.definition, evaluation, keep(next.definition, evaluation)))
        return setNotice(texts(SEND_ERRORS.formChanged!))
      }
      if (next) {
        now = evaluateForm(definition, values, types, checkAnswers(next.checks, answerChecks))
        found = errorsIn(now)
        // An answer that counts now can bring up more questions, here or on a later page. They have to be seen first.
        const after = getSteps(definition, now, keep(definition, now))
        const ids = (one?: typeof step) => one?.questions.map(({ id }) => id).join()
        if (!Object.keys(found).length && ids(after[index]) !== ids(step)) return setErrors({})
        last = index >= after.length - 1
      }
    }
    if (Object.keys(found).length) return void showErrors(found)
    setErrors({})
    if (last) void submit(now)
    else go(index + 1)
  }

  /** They have paid, or their answers are on their way to another place. The next one starts from the beginning. */
  const forget = () => {
    key.current = ''
    sentAs.current = ''
    storePayment()
    store()
    change({})
  }
  const frame = { design: definition.design, context, fonts, fullPage, styles, className, style, motion: focusNext.current === 'step' || undefined }
  const { welcome, confirmation = {} } = definition
  const left = pools.map((pool) => live.places?.left?.[pool]).reduce((least, one) => (one === undefined || (least !== undefined && least < one) ? least : one), undefined)
  const placesNote = full ? texts('fullWaiting') : left === undefined ? '' : left === 1 ? texts('placeLeft') : texts('placesLeftNow', { count: left })

  const thanks = <div role="status"><Screen screen={confirmation} title={texts('thanksTitle')} message={confirmation.title ? undefined : texts('thanksMessage')} context={context} focusRef={stepRef} action={<DoneAction screen={confirmation} context={context} />} /></div>
  const waitingNote = () => {
    const { title, message } = definition.places?.waiting ?? {}
    return <div role="status"><Screen screen={{ title, message }} title={texts('waitingTitle')} message={title ? undefined : texts('waitingMessage')} context={context} focusRef={stepRef} /></div>
  }
  if (place === 'pay' && paying) {
    const { url } = paying.status ?? {}
    // The rest of the page couldn't be loaded, for example because they went offline. Their answers are stored, and so is the way back here.
    const broken = <div role="status"><Screen screen={{}} title={texts('payUnknownTitle')} message={texts('payUnknownMessage')} context={context} focusRef={stepRef} action={
      url && /^https?:/.test(url) ? <a className="pf__button" href={url} target="_top">{texts('payContinue')}</a> : <button type="button" className="pf__button" onClick={() => location.reload()}>{texts('payCheck')}</button>
    } /></div>
    return (
      <Frame {...frame} look={confirmation}>
        <Boundary fallback={broken}>
          <Suspense fallback={<div className="pf__step" aria-busy="true" />}>
            <PaymentView
              key={paying.token} start={paying} url={`${serverURL}${path}/${form.id}/payment`} context={context} messages={messages} done={thanks} waiting={waitingNote()}
              pretend={isTest ? () => { forget(); go('done') } : undefined}
              onChange={kept && !form.closed ? () => { storePayment(); payToken.current = ''; key.current = ''; sentAs.current = ''; store(values); void load.current().catch(() => undefined); go(0) } : undefined}
              onKnown={() => { storePayment({ token: paying.token }); endReturn(paying) }}
              onGone={() => { storePayment(); setPaying(undefined); go(form.closed ? 'closed' : isFull(live) ? 'full' : definition.welcome ? 'welcome' : 0) }}
              onSettled={({ state, amount, currency, test }) => { forget(); if (state === 'paid' && paying.returned && !thanked.current) { thanked.current = true; onPaid?.({ amount, currency, test: Boolean(test) }) } }}
            />
          </Suspense>
        </Boundary>
      </Frame>
    )
  }
  if (place === 'gone' || (lost && (place === 'welcome' || typeof place === 'number'))) {
    return <Frame {...frame}><div role="status"><Screen screen={{}} title={texts('goneTitle')} message={texts('goneMessage')} context={context} focusRef={stepRef} /></div></Frame>
  }
  if (place === 'full' || (full && !definition.places?.waitingList && (place === 'welcome' || typeof place === 'number'))) {
    return <Frame {...frame}><div role="status"><Screen screen={{}} title={texts('fullTitle')} message={texts('fullMessage')} context={context} focusRef={stepRef} /></div></Frame>
  }
  // They come back from paying. What happened to it is asked for in a moment, so it doesn't say “closed” until then.
  if (place === 'returning') return <Frame {...frame} look={confirmation}><div className="pf__step" aria-busy="true" /></Frame>
  if (place === 'welcome' && welcome) {
    return (
      <Frame {...frame} look={welcome}>
        <Screen screen={welcome} context={context} focusRef={stepRef} action={<button type="button" className="pf__button" onClick={() => go(0)}>{read(welcome.button, texts('start'))}</button>} />
      </Frame>
    )
  }
  if (place === 'done') {
    return (
      <Frame {...frame} look={confirmation}>
        {thanks}
      </Frame>
    )
  }
  if (place === 'waiting') {
    return <Frame {...frame} look={confirmation}>{waitingNote()}</Frame>
  }
  if (place === 'closed' || !step) {
    return <Frame {...frame}><div role="status"><Screen screen={{}} title={texts('closedTitle')} message={texts('closedMessage')} context={context} focusRef={stepRef} /></div></Frame>
  }
  // Someone who only gets on the waiting list isn't asked to pay.
  const due = isLast && !full ? paymentDue(definition, seen.answers) : undefined
  const owed = due && 'amount' in due ? due : undefined
  return (
    <Frame {...frame} look={step.page} progress={{ step: index + 1, total: steps.length }}>
      <form noValidate onSubmit={(event) => void advance(event)}>
        {index === 0 && placesNote && <p className="pf__places">{placesNote}</p>}
        <div key={`${step.page.id}:${index}`} className="pf__step" ref={stepRef} tabIndex={-1} inert={sending}>
          <StepView step={step} opensPage={steps[index - 1]?.page !== step.page} display={definition.design?.display} values={shown} errors={errors} onAnswer={answer} context={context} />
        </div>
        {/* People never see or reach this. Bots that fill in every field give themselves away. */}
        <div className="pf__trap" aria-hidden="true"><label>Leave this empty<input ref={trapRef} type="text" name="pf-extra" tabIndex={-1} autoComplete="off" /></label></div>
        {notice && <div className="pf__notice" role="alert">{notice}</div>}
        {definition.payment && <p className="pf__due" aria-live="polite">{owed && <>{texts('payNext', { amount: formatMoney(owed.amount, owed.currency, locale) })}{live.payment?.test && <span className="pf__test">{texts('payTestMode')}</span>}</>}</p>}
        <div className="pf__actions">
          {(index > 0 || welcome) && <button type="button" className="pf__button pf__button--quiet" aria-disabled={sending || undefined} onClick={() => sending || go(index > 0 ? index - 1 : 'welcome')}>{texts('back')}</button>}
          <button type="submit" className="pf__button" aria-disabled={sending || undefined}>{sending ? texts('sending') : isLast ? read(definition.submitLabel, texts(owed ? 'payContinue' : 'submit')) : texts('next')}</button>
        </div>
      </form>
    </Frame>
  )
}
