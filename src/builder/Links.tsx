import { useState } from 'react'
import { canLink, linkedQuestions, linkWith, resolveText, type Choice, type Given, type Question } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Check, Row, SelectRow, TextRow } from './ui.js'

/** Whether a link may answer this question, and whether visitors see it at all. */
export function LinkSettings({ question }: { question: Question }) {
  const t = useT()
  const { definition, types, edit, read } = useEditor()
  const { id, link, hidden } = question
  if (!canLink(types.get(question.type)) && link === undefined) return null
  const linkProblem = ops.linkProblem(definition, question)
  const set = (changes: Partial<Question>, tag?: string) => edit((form) => ops.updateQuestion(form, id, changes), tag && `${tag}:${id}`)
  return (
    <>
      <Check
        label={t('A link can answer this')} checked={link !== undefined} hint={t('Opens the form with this question filled in.')}
        onChange={(on) => set(on ? { link: ops.freeLinkName(definition, read(question.label).value || read(question.label).hint) } : { link: undefined, hidden: undefined })}
      />
      {link !== undefined && (
        <>
          <TextRow label={t('Its name in the link')} value={link} error={linkProblem && t(linkProblem)} hint={t('As in ?{name}=…  Links you’ve already shared use this name.', { name: link })} onChange={(value) => set({ link: value.trim() }, 'link')} />
          <Check
            label={t('Hide it from visitors')} checked={hidden === true} onChange={(on) => set({ hidden: on || undefined, ...(on && { required: undefined }) })}
            hint={t('You still see the answer with each response. Anyone can change a link, so don’t rely on it for prices or access.')}
          />
        </>
      )}
    </>
  )
}

/** One field for each question a link can answer. */
export function LinkFields({ given, onChange }: { given: Given; onChange: (given: Given) => void }) {
  const t = useT()
  const { definition, types, words, context } = useEditor()
  return linkedQuestions(definition).map((question) => {
    const { id, link, settings } = question
    const kind = types.get(question.type)?.kind
    const value = given[link] ?? ''
    const set = (next: unknown) => onChange({ ...given, [link]: next })
    const label = nameOf(question, words)
    const choices = kind === 'choice' || kind === 'choices' ? (settings?.choices ?? []) as Choice[] : undefined
    if (choices && kind === 'choice') {
      return <SelectRow key={id} label={label} value={String(value)} onChange={set} options={[{ value: '', label: t('Leave it empty') }, ...choices.map((choice) => ({ value: choice.id, label: resolveText(choice.label, context.locale, context.fallbackLocale) || t('Untitled') }))]} />
    }
    if (choices) {
      const picked = Array.isArray(value) ? value as string[] : []
      return (
        <fieldset key={id} className="pfb-row pfb-fieldset">
          <legend className="pfb-label">{label}</legend>
          {choices.map((choice) => <Check key={choice.id} label={resolveText(choice.label, context.locale, context.fallbackLocale) || t('Untitled')} checked={picked.includes(choice.id)} onChange={(on) => set(on ? [...picked, choice.id] : picked.filter((one) => one !== choice.id))} />)}
        </fieldset>
      )
    }
    const type = kind === 'number' ? 'number' : question.type === 'date' || question.type === 'time' ? question.type : 'text'
    return <Row key={id} label={label}>{(field) => <input id={field} className="pfb-input" type={type} step={kind === 'number' ? 'any' : undefined} value={String(value)} onChange={(event) => set(event.target.value)} />}</Row>
  })
}

/** Writes a link that opens the form with some answers filled in. */
export function LinkMaker({ liveURL }: { liveURL?: string }) {
  const t = useT()
  const { definition } = useEditor()
  const [given, setGiven] = useState<Given>({})
  const [copied, setCopied] = useState(false)
  if (!linkedQuestions(definition).length) return null
  const names = new Set(linkedQuestions(definition).map(({ link }) => link))
  const query = linkWith(Object.fromEntries(Object.entries(given).filter(([name]) => names.has(name))))
  // A link has to work in an email, so it needs the whole address.
  const [address = '', hash] = (liveURL ? new URL(liveURL, location.origin).href : '').split('#')
  const url = `${address}${query && (address.includes('?') ? '&' : '?')}${query}${hash === undefined ? '' : `#${hash}`}`
  return (
    <section>
      <h2>{t('Links that fill in answers')}</h2>
      <div className="pfb-stack">
        <LinkFields given={given} onChange={(next) => { setGiven(next); setCopied(false) }} />
        <Row label={t('Your link')} hint={liveURL ? undefined : t('Put this after the address of the page that shows the form.')}>
          {(id, describedBy) => (
            <div className="pfb-copy">
              <input id={id} aria-describedby={describedBy} className="pfb-input" readOnly value={url} placeholder={t('Choose an answer above')} onFocus={(event) => event.target.select()} />
              <button type="button" className="pfb-button" disabled={!query} onClick={() => { void navigator.clipboard.writeText(url).then(() => setCopied(true), () => {}) }}>{copied ? t('Copied') : t('Copy')}</button>
            </div>
          )}
        </Row>
        <p role="status" className="pfb-sr">{copied ? t('The link is copied.') : ''}</p>
      </div>
    </section>
  )
}
