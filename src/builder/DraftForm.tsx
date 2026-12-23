import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { FormDefinition } from '../core/index.js'
import { mark, useT, type Translate } from './translate.js'

export type DraftResult = { ok: true; name: string; definition: FormDefinition; withoutRule: string[]; leftOut?: string[] } | { ok: false; error?: string }

export interface DraftFormProps {
  draft: (description: string, signal: AbortSignal) => Promise<DraftResult>
  onUse: (name: string, definition: FormDefinition) => void
  cover: (definition: FormDefinition) => ReactNode
  /** The form is being created. */
  busy?: boolean
}

const LONGEST = 10_000
/** The first few, so a long list can't push the button off the screen. */
const SHOWN = 5
const named = (labels: string[], t: Translate) => ({ names: labels.slice(0, SHOWN).map((value) => t('“{value}”', { value })).join(', '), count: labels.length - SHOWN })

const PROBLEMS: Record<string, string> = {
  noForm: mark('That didn’t turn into a form. Say what it’s for and what you need to know, then try again.'),
  tooLong: mark('That’s too long. Use up to {max} characters.'),
  tooMany: mark('That was a lot of drafts in a short time. Wait a few minutes, then try again.'),
  notAllowed: mark('You can’t create forms on this site.'),
  offline: mark('Check your connection, then try again.'),
}

/** Describe a form, look at the draft, and use it or say it better. Nothing is saved before that. */
export function DraftForm({ draft, onUse, cover, busy }: DraftFormProps) {
  const t = useT()
  const id = useId()
  const [description, setDescription] = useState('')
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState('')
  const [found, setFound] = useState<Extract<DraftResult, { ok: true }>>()
  const stop = useRef<AbortController>(undefined)
  // A draft nobody waits for still costs money.
  useEffect(() => () => stop.current?.abort(), [])

  const ask = async () => {
    const mine = (stop.current = new AbortController())
    setAsking(true)
    setProblem('')
    const result = await draft(description, mine.signal)
    // Stopped, or the page is gone.
    if (mine.signal.aborted) return
    setAsking(false)
    if (result.ok) setFound(result)
    else setProblem(PROBLEMS[result.error ?? ''] ?? mark('The draft didn’t work out. Try again in a moment.'))
  }
  const cancel = () => { stop.current?.abort(); setAsking(false) }

  const everything = found?.definition.pages.flatMap((page) => page.questions) ?? []
  const questions = everything.filter(({ type }) => type !== 'statement')
  const pages = found?.definition.pages.length ?? 0
  const size = { count: questions.length, pages }
  const always = everything.filter(({ id }) => found?.withoutRule.includes(id)).map(({ label }) => String(label))
  const leftOut = found?.leftOut ?? []
  const { length } = description.trim()
  return (
    <section className="pfb-draft" aria-labelledby={`${id}-label`}>
      <form onSubmit={(event) => { event.preventDefault(); void ask() }}>
        <label id={`${id}-label`} htmlFor={id}>{t('Describe the form you need')}</label>
        <textarea id={id} className="pfb-input" value={description} readOnly={asking} aria-describedby={`${id}-hint`} placeholder={t('A sign-up for our spring cleanup on April 10. We need to know who’s coming, which shift, and whether they bring tools.')} onChange={(event) => setDescription(event.target.value)} />
        <p id={`${id}-hint`} className="pfb-hint">{t('You can also paste the text of an old form. AI writes a draft, so read it through before you publish it.')}</p>
        {length > LONGEST * 0.9 && <p className={length > LONGEST ? 'pfb-problem' : 'pfb-hint'} role="status">{length > LONGEST && t(PROBLEMS.tooLong!, { max: LONGEST })} {t('{count} of {max} characters', { count: length, max: LONGEST })}</p>}
        <div className="pfb-buttons">
          <button type="submit" className={`pfb-button${found ? '' : ' pfb-button--main'}`} disabled={asking || busy || !length || length > LONGEST}>{asking ? t('Writing a draft…') : found ? t('Write another draft') : t('Write a draft')}</button>
          {asking && <button type="button" className="pfb-button" onClick={cancel}>{t('Cancel')}</button>}
        </div>
        <div role="status">{asking && <p className="pfb-hint">{t('This can take a minute.')}</p>}{found && !asking && <p className="pfb-hint">{t('The draft is ready.')}</p>}</div>
        {problem && <p role="alert" className="pfb-problem">{t(problem, { max: LONGEST })}</p>}
      </form>
      {found && (
        <div className="pfb-draft__result">
          <span className="pfb-card">{cover(found.definition)}<b>{found.name || t('Untitled form')}</b><span className="pfb-card__text">{pages === 1 ? t({ one: '{count} question on 1 page', other: '{count} questions on 1 page' }, size) : t({ one: '{count} question on {pages} pages', other: '{count} questions on {pages} pages' }, size)}</span></span>
          {always.length > 0 && <p className="pfb-hint">{always.length > SHOWN ? t('Always shown for now, because the rule didn’t work: {names} and {count} more. You can add one in the builder.', named(always, t)) : t('Always shown for now, because the rule didn’t work: {names}. You can add one in the builder.', named(always, t))}</p>}
          {leftOut.length > 0 && <p className="pfb-hint">{leftOut.length > SHOWN ? t('Not in the draft, because it couldn’t be set up: {names} and {count} more. You can add it in the builder.', named(leftOut, t)) : t('Not in the draft, because it couldn’t be set up: {names}. You can add it in the builder.', named(leftOut, t))}</p>}
          <div className="pfb-buttons"><button type="button" className="pfb-button pfb-button--main" disabled={busy || asking} onClick={() => onUse(found.name, found.definition)}>{t('Use this draft')}</button></div>
        </div>
      )}
    </section>
  )
}
