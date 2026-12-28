import { Boundary } from './Boundary.js'
import { useEffect, useId, useState, type ComponentType, type ReactNode } from 'react'
import {
  defaultQuestionTypes, errorMessage, FORM_POOL, formatAnswer, poolOf, resolveText, videoSource,
  type AnswerError, type Choice, type FormImage, type Question, type QuestionTypes,
} from '../core/index.js'
import { localeTag } from '../core/util.js'
import { inline, Prose } from './inline.js'
import { FileField, type UploadFile } from './FileField.js'
import type { Texts } from './texts.js'

export interface FormContext {
  locale?: string
  fallbackLocale?: string
  messages?: Record<string, string>
  texts: Texts
  /** Put in front of addresses that start with `/`, when Payload runs on another origin. */
  origin?: string
  types: QuestionTypes
  components?: Record<string, ComponentType<FieldProps>>
  /** Sends a file before the form is sent, for `file` questions. */
  upload?: UploadFile
  maxFileBytes?: number
  /** What is full right now, on forms that can be full. */
  places?: { full: string[]; left?: Record<string, number> }
  /** Whether someone can still pick what is full, and wait for it. */
  waitingList?: boolean
}

/** What a component for a custom question type gets. */
export interface FieldProps {
  question: Question
  value: unknown
  /** Takes the new value, or a function that gets the newest value and returns the next. */
  onChange: (value: unknown) => void
  /** Give your control these, so the label and messages belong to it. */
  controlProps: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true; 'aria-required'?: true }
  /** For groups of controls, which can't use the label's `for`. */
  labelId: string
  context: FormContext
}

export const resolveUrl = (url: string, origin?: string) => (origin && url.startsWith('/') ? origin.replace(/\/$/, '') + url : url)

export function Picture({ image, context, className }: { image: FormImage; context: FormContext; className?: string }) {
  return (
    <img
      className={className} src={resolveUrl(image.url, context.origin)} alt={resolveText(image.alt, context.locale, context.fallbackLocale)}
      style={{ objectPosition: `${image.focusX ?? 50}% ${image.focusY ?? 50}%` }} decoding="async"
    />
  )
}

const INPUTS: Record<string, { type: string; inputMode?: 'email' | 'tel' | 'url'; autoComplete?: string }> = {
  shortText: { type: 'text' },
  email: { type: 'email', inputMode: 'email', autoComplete: 'email' },
  phone: { type: 'tel', inputMode: 'tel', autoComplete: 'tel' },
  url: { type: 'url', inputMode: 'url', autoComplete: 'url' },
  date: { type: 'date' },
  time: { type: 'time' },
}

function TextInput({ question, value, onChange, controlProps }: FieldProps) {
  const { type, ...rest } = INPUTS[question.type]!
  const { min, max, purpose } = (question.settings ?? {}) as { min?: string; max?: string; purpose?: string }
  return <input {...controlProps} {...rest} {...(purpose && { autoComplete: purpose })} className="pf__input" type={type} min={min} max={max} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
}

function LongText({ value, onChange, controlProps }: FieldProps) {
  return <textarea {...controlProps} className="pf__input" rows={4} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
}

/** Keeps what was typed, such as "1." on the way to "1.5", and passes on the number it stands for. */
function NumberInput({ question, value, onChange, controlProps }: FieldProps) {
  const [typed, setTyped] = useState(value === undefined ? '' : String(value))
  const read = (text: string) => {
    const plain = text.trim().replace(',', '.')
    // Very small and very large numbers come back from a saved form as "1e-7".
    return plain === '' ? undefined : /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(plain) ? Number(plain) : text
  }
  const shown = value === undefined ? '' : String(value)
  if (read(typed) !== value && typed !== shown) setTyped(shown)
  return (
    <input
      {...controlProps} className="pf__input" type="text" inputMode={question.settings?.integer ? 'numeric' : 'decimal'} autoComplete="off" value={typed}
      onChange={(event) => { setTyped(event.target.value); onChange(read(event.target.value)) }}
    />
  )
}

const choicesOf = (question: Question) => (question.settings?.choices ?? []) as Choice[]
const label = (text: Choice['label'], context: FormContext) => resolveText(text, context.locale, context.fallbackLocale)

/** Whether a choice can be picked, and what to say about its places. */
function placesOf(question: Question, choice: Choice, { places, waitingList, texts }: FormContext): { full: boolean; note: string } {
  const pool = poolOf(question.id, choice.id)
  if (!places) return { full: false, note: '' }
  if (places.full.includes(pool)) return { full: !waitingList, note: texts(waitingList ? 'choiceWaiting' : 'choiceIsFull') }
  // With the whole form full, free places of one choice are no use to anyone.
  const left = places.full.includes(FORM_POOL) ? undefined : places.left?.[pool]
  return { full: false, note: left === undefined ? '' : texts('choiceLeft', { count: left }) }
}
/** The label, and next to it what there is to know about its places. */
const Label = ({ choice, note, context }: { choice: Choice; note: string; context: FormContext }) => (
  <span>{inline(label(choice.label, context))}{note && <>{' '}<small className="pf__left">({note})</small></>}</span>
)

function Dropdown({ question, value, onChange, controlProps, context }: FieldProps) {
  return (
    <select {...controlProps} className="pf__input" value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value || undefined)}>
      <option value="">{context.texts('chooseOne')}</option>
      {choicesOf(question).map((choice) => {
        const { full, note } = placesOf(question, choice, context)
        return <option key={choice.id} value={choice.id} disabled={full && value !== choice.id}>{label(choice.label, context)}{note && ` (${note})`}</option>
      })}
    </select>
  )
}

function Radios({ question, value, onChange, controlProps, context }: FieldProps) {
  return (
    <div className="pf__choices">
      {choicesOf(question).map((choice, index) => {
        const { full, note } = placesOf(question, choice, context)
        return (
          <label key={choice.id} className="pf__choice" data-full={full || undefined}>
            <input type="radio" id={index ? undefined : controlProps.id} name={controlProps.id} value={choice.id} checked={value === choice.id} disabled={full && value !== choice.id} onChange={() => onChange(choice.id)} />
            <Label choice={choice} note={note} context={context} />
          </label>
        )
      })}
      {/* A radio button can't be unticked, so without this there would be no way back. */}
      {!question.required && value !== undefined && (
        <button type="button" className="pf__link" onClick={(event) => { event.currentTarget.parentElement!.querySelector<HTMLElement>('input:checked')?.focus(); onChange(undefined) }}>{context.texts('clearChoice')}</button>
      )}
    </div>
  )
}

function Checkboxes({ question, value, onChange, controlProps, context }: FieldProps) {
  const chosen = Array.isArray(value) ? (value as string[]) : []
  return (
    <div className="pf__choices">
      {choicesOf(question).map((choice, index) => {
        const { full, note } = placesOf(question, choice, context)
        return (
        <label key={choice.id} className="pf__choice" data-full={full || undefined}>
          <input
            // What was ticked before it was full can still be taken back.
            type="checkbox" id={index ? undefined : controlProps.id} checked={chosen.includes(choice.id)} disabled={full && !chosen.includes(choice.id)}
            // In the order of the form, whatever order they were ticked in.
            onChange={(event) => onChange(choicesOf(question).map(({ id }) => id).filter((id) => (id === choice.id ? event.target.checked : chosen.includes(id))))}
          />
          <Label choice={choice} note={note} context={context} />
        </label>
        )
      })}
    </div>
  )
}

function Rating({ question, value, onChange, controlProps, context }: FieldProps) {
  const { max = 5, look = 'stars', lowLabel, highLabel } = (question.settings ?? {}) as { max?: number; look?: string; lowLabel?: Choice['label']; highLabel?: Choice['label'] }
  const ends = [lowLabel, highLabel].map((text) => (text ? label(text, context) : ''))
  return (
    <>
      <div className="pf__rating">
        {Array.from({ length: max }, (_, index) => index + 1).map((score) => (
          <label key={score} className={`pf__star${look === 'numbers' ? ' pf__star--number' : ''}`} data-on={typeof value === 'number' && score <= value}>
            <input
              type="radio" id={score === 1 ? controlProps.id : undefined} name={controlProps.id} checked={value === score} onChange={() => onChange(score)}
              aria-label={[context.texts('ratingValue', { value: score, max }), score === 1 ? ends[0] : score === max ? ends[1] : ''].filter(Boolean).join(', ')}
            />
            {look === 'numbers' ? <span aria-hidden="true">{score}</span>
              : <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z" /></svg>}
          </label>
        ))}
      </div>
      {ends.some(Boolean) && <div className="pf__ends" aria-hidden="true"><span>{ends[0]}</span><span>{ends[1]}</span></div>}
    </>
  )
}

const COUNTRIES = 'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ')

const ADDRESS: [part: string, text: string, autoComplete: string, wide?: true][] = [
  ['line1', 'addressLine1', 'address-line1', true], ['line2', 'addressLine2', 'address-line2', true],
  ['city', 'addressCity', 'address-level2'], ['region', 'addressRegion', 'address-level1'], ['postalCode', 'addressPostalCode', 'postal-code'],
]

function AddressInput({ value, onChange, controlProps, context }: FieldProps) {
  const address = (typeof value === 'object' && value !== null ? value : {}) as Record<string, string>
  const set = (part: string, text: string) => {
    const next = { ...address, [part]: text }
    if (!text) delete next[part]
    onChange(Object.keys(next).length ? next : undefined)
  }
  // Servers and browsers can name and sort countries differently, so the list is made in the browser.
  const [countries, setCountries] = useState<[string, string][]>([])
  useEffect(() => {
    const locale = localeTag(context.locale)
    const names = new Intl.DisplayNames([locale ?? navigator.language, 'en'], { type: 'region' })
    setCountries(COUNTRIES.map((code): [string, string] => [code, names.of(code) ?? code]).sort((a, b) => a[1].localeCompare(b[1], locale)))
  }, [context.locale])
  return (
    <div className="pf__parts">
      {ADDRESS.map(([part, text, autoComplete, wide], index) => (
        <label key={part} className={`pf__part${wide ? ' pf__part--wide' : ''}`}>
          {context.texts(text)}
          <input id={index ? undefined : controlProps.id} className="pf__input" type="text" autoComplete={autoComplete} value={address[part] ?? ''} onChange={(event) => set(part, event.target.value)} />
        </label>
      ))}
      <label className="pf__part">
        {context.texts('addressCountry')}
        <select className="pf__input" autoComplete="country" value={address.country ?? ''} onChange={(event) => set('country', event.target.value)}>
          <option value="">{context.texts('chooseOne')}</option>
          {countries.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </label>
    </div>
  )
}

const CONTROLS: Record<string, ComponentType<FieldProps>> = {
  shortText: TextInput, email: TextInput, phone: TextInput, url: TextInput, date: TextInput, time: TextInput,
  longText: LongText, number: NumberInput, dropdown: Dropdown, radio: Radios, checkboxes: Checkboxes, rating: Rating, address: AddressInput, file: FileField,
}
/** Several controls under one question, so the question is a legend and not a label. */
const GROUPS = new Set(['radio', 'checkboxes', 'rating', 'address', 'file'])

function Content({ question, context }: { question: Question; context: FormContext }) {
  const text = resolveText(question.label, context.locale, context.fallbackLocale)
  const help = resolveText(question.help, context.locale, context.fallbackLocale)
  const settings = question.settings ?? {}
  if (question.type === 'statement') {
    return (
      <div className="pf__statement" data-size={(settings.size as string) ?? 'medium'} data-align={settings.align as string}>
        <h3 className="pf__heading">{inline(text)}</h3>
        <Prose className="pf__prose" text={help} />
      </div>
    )
  }
  const video = question.type === 'video' ? videoSource(settings.url) : undefined
  return (
    <figure className="pf__figure">
      {question.type === 'image' && settings.image ? <Picture image={{ ...(settings.image as FormImage), alt: text }} context={context} /> : null}
      {video?.kind === 'frame' && <iframe src={video.src} title={text} loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
      {video?.kind === 'file' && <video src={resolveUrl(video.src, context.origin)} aria-label={text} controls preload="metadata" playsInline />}
      {help && <figcaption className="pf__help">{inline(help)}</figcaption>}
    </figure>
  )
}

export interface FieldViewProps {
  question: Question
  value: unknown
  error?: AnswerError
  onChange: (value: unknown) => void
  context: FormContext
}

export function Field({ question, value, error, onChange, context }: FieldViewProps) {
  const id = `${useId()}${question.id}`
  const half = question.width === 'half' ? ' pf__item--half' : ''
  const type = context.types.get(question.type) ?? defaultQuestionTypes.get(question.type)
  if (type?.kind === 'none' && !context.components?.[question.type]) return <div className={`pf__item${half}`}><Content question={question} context={context} /></div>

  const text = resolveText(question.label, context.locale, context.fallbackLocale)
  const help = resolveText(question.help, context.locale, context.fallbackLocale)
  const describedBy = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ') || undefined
  const controlProps: FieldProps['controlProps'] = {
    id, 'aria-describedby': describedBy,
    ...(error && { 'aria-invalid': true as const }), ...(question.required && { 'aria-required': true as const }),
  }
  const name: ReactNode = <>{inline(text)}{question.required && <span className="pf__mark"> {context.texts('requiredMark')}</span>}</>
  const hint = help && <Prose id={`${id}-help`} className="pf__help pf__prose" text={help} />
  const problem = error && <p id={`${id}-error`} className="pf__error">{errorMessage(error, context.messages, context.locale)}</p>
  const props: FieldProps = { question, value, onChange, controlProps, labelId: `${id}-label`, context }

  if (question.type === 'checkbox' && !context.components?.checkbox) {
    return (
      <div className={`pf__item${half}`} data-question={question.id}>
        <label className="pf__choice"><input {...controlProps} type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} /><span id={props.labelId}>{name}</span></label>
        {hint}{problem}
      </div>
    )
  }
  const Own = context.components?.[question.type]
  if (type?.compute && !Own) {
    // In the builder there are no answers yet.
    const result = value ?? type.compute(question.settings ?? {}, {})
    return (
      <div className={`pf__item pf__result${half}`} data-question={question.id}>
        <div className="pf__label" id={props.labelId}>{name}</div>
        <output className="pf__sum" aria-labelledby={props.labelId} aria-describedby={describedBy}>{formatAnswer(type, result, question.settings, context.locale)}</output>
        {hint}
      </div>
    )
  }
  // They come from a collection, and it offers none right now.
  if (question.settings?.choicesFrom !== undefined && question.settings.choices && !choicesOf(question).length) {
    return (
      <div className={`pf__item${half}`} data-question={question.id}>
        <div className="pf__label" id={props.labelId}>{inline(text)}</div>
        <p className="pf__help">{context.texts('nothingOffered')}</p>{problem}
      </div>
    )
  }
  const Control = CONTROLS[question.type]
  const control = Own ? <Boundary fallback={<p className="pf__help">{context.texts('questionFailed')}</p>}><Own {...props} /></Boundary> : Control ? <Control {...props} /> : <p className="pf__help">{question.type}</p>
  return GROUPS.has(question.type) && !context.components?.[question.type] ? (
    <fieldset className={`pf__item${half}`} data-question={question.id} aria-describedby={describedBy} aria-invalid={error ? true : undefined}>
      <legend className="pf__label" id={props.labelId}>{name}</legend>
      {hint}<div className="pf__control">{control}</div>{problem}
    </fieldset>
  ) : (
    <div className={`pf__item${half}`} data-question={question.id}>
      <label className="pf__label" id={props.labelId} htmlFor={id}>{name}</label>
      {hint}<div className="pf__control">{control}</div>{problem}
    </div>
  )
}
