import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { FormDefinition } from '../core/index.js'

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
const named = (labels: string[]) => labels.slice(0, 5).map((label) => `“${label}”`).join(', ') + (labels.length > 5 ? ` and ${labels.length - 5} more` : '')

const PROBLEMS: Record<string, string> = {
  noForm: 'That didn’t turn into a form. Say what it’s for and what you need to know, then try again.',
  tooLong: 'That’s too long. Use up to 10,000 characters.',
  tooMany: 'That was a lot of drafts in a short time. Wait a few minutes, then try again.',
  notAllowed: 'You can’t create forms on this site.',
  offline: 'Check your connection, then try again.',
}

/** Describe a form, look at the draft, and use it or say it better. Nothing is saved before that. */
export function DraftForm({ draft, onUse, cover, busy }: DraftFormProps) {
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
    else setProblem(PROBLEMS[result.error ?? ''] ?? 'The draft didn’t work out. Try again in a moment.')
  }
  const cancel = () => { stop.current?.abort(); setAsking(false) }

  const everything = found?.definition.pages.flatMap((page) => page.questions) ?? []
  const questions = everything.filter(({ type }) => type !== 'statement')
  const count = (number: number, one: string, more: string) => `${number} ${number === 1 ? one : more}`
  const always = everything.filter(({ id }) => found?.withoutRule.includes(id)).map(({ label }) => String(label))
  const { length } = description.trim()
  return (
    <section className="pfb-draft" aria-labelledby={`${id}-label`}>
      <form onSubmit={(event) => { event.preventDefault(); void ask() }}>
        <label id={`${id}-label`} htmlFor={id}>Describe the form you need</label>
        <textarea id={id} className="pfb-input" value={description} readOnly={asking} aria-describedby={`${id}-hint`} placeholder="A sign-up for our spring cleanup on April 10. We need to know who’s coming, which shift, and whether they bring tools." onChange={(event) => setDescription(event.target.value)} />
        <p id={`${id}-hint`} className="pfb-hint">You can also paste the text of an old form. AI writes a draft, so read it through before you publish it.</p>
        {length > LONGEST * 0.9 && <p className={length > LONGEST ? 'pfb-problem' : 'pfb-hint'} role="status">{length > LONGEST ? PROBLEMS.tooLong : ''} {length.toLocaleString('en')} of {LONGEST.toLocaleString('en')} characters</p>}
        <div className="pfb-buttons">
          <button type="submit" className={`pfb-button${found ? '' : ' pfb-button--main'}`} disabled={asking || busy || !length || length > LONGEST}>{asking ? 'Writing a draft…' : found ? 'Write another draft' : 'Write a draft'}</button>
          {asking && <button type="button" className="pfb-button" onClick={cancel}>Cancel</button>}
        </div>
        <div role="status">{asking && <p className="pfb-hint">This can take a minute.</p>}{found && !asking && <p className="pfb-hint">The draft is ready.</p>}</div>
        {problem && <p role="alert" className="pfb-problem">{problem}</p>}
      </form>
      {found && (
        <div className="pfb-draft__result">
          <span className="pfb-card">{cover(found.definition)}<b>{found.name || 'Untitled form'}</b><span className="pfb-card__text">{count(questions.length, 'question', 'questions')} on {count(found.definition.pages.length, 'page', 'pages')}</span></span>
          {always.length > 0 && <p className="pfb-hint">Always shown for now, because the rule didn’t work: {named(always)}. You can add one in the builder.</p>}
          {found.leftOut && found.leftOut.length > 0 && <p className="pfb-hint">Not in the draft, because it couldn’t be set up: {named(found.leftOut)}. You can add it in the builder.</p>}
          <div className="pfb-buttons"><button type="button" className="pfb-button pfb-button--main" disabled={busy || asking} onClick={() => onUse(found.name, found.definition)}>Use this draft</button></div>
        </div>
      )}
    </section>
  )
}
