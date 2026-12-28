import { useLayoutEffect, useRef } from 'react'
import { canBeFull, fitsInput, isEmail, mentionsPayment, mentionsPlace, PAYMENT_AMOUNT, PAYMENT_LINK, PLACE, type ActionFollowUp, type ActionInfo, type ActionInput, type EmailFollowUp, type FollowUp, type LocalizedText, type Question } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf } from './meta.js'
import * as ops from './ops.js'
import { RuleFields } from './RuleEditor.js'
import { createT, useT } from './translate.js'
import { IconButton, Row, Select, SelectRow, TextRow } from './ui.js'

/** Answers are stored by id. People see the question instead: `{{Your name}}`. */
export function answerNames(questions: readonly Question[], name: (question: Question) => string, t = createT(), { paid = false, limited = false } = {}) {
  const byId = new Map([['answers', t('All answers')], ...(paid ? [[PAYMENT_AMOUNT, t('Amount to pay')], [PAYMENT_LINK, t('Link to pay')]] as const : []), ...(limited ? [[PLACE, t('Place or waiting list')]] as const : [])])
  const taken = new Set(byId.values())
  for (const question of questions) {
    const base = name(question).replace(/[{}\n]/g, ' ').trim() || t('Untitled')
    let label = base
    for (let count = 2; taken.has(label); count++) label = `${base} (${count})`
    taken.add(label)
    byId.set(question.id, label)
  }
  const byName = new Map([...byId].map(([id, label]) => [label, id]))
  const swap = (names: Map<string, string>) => (text: string) => text.replace(/\{\{([^{}]+)\}\}/g, (all, name: string) => (names.has(name.trim()) ? `{{${names.get(name.trim())}}}` : all))
  return { options: [...byId].map(([value, label]) => ({ value, label })), show: swap(byId), store: swap(byName) }
}

function TextWithAnswers({ label, insertLabel, text, lines, names, onChange }: { label: string; /** Of the menu that puts an answer in. */ insertLabel: string; text: LocalizedText; lines?: number; names: ReturnType<typeof answerNames>; onChange: (text: LocalizedText) => void }) {
  const t = useT()
  const { read, write } = useEditor()
  const { value, hint } = read(text)
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const caret = useRef<number | undefined>(undefined)
  const shown = names.show(value)
  useLayoutEffect(() => {
    if (caret.current === undefined) return
    input.current!.focus()
    input.current!.setSelectionRange(caret.current, caret.current)
    caret.current = undefined
  })
  const insert = (id: string) => {
    const [from, to] = [input.current?.selectionStart ?? shown.length, input.current?.selectionEnd ?? shown.length]
    const mark = `${/\S$/.test(shown.slice(0, from)) ? ' ' : ''}${names.show(`{{${id}}}`)}`
    caret.current = from + mark.length
    onChange(write(text, names.store(shown.slice(0, from) + mark + shown.slice(to))))
  }
  return (
    <div>
      <TextRow label={label} lines={lines} inputRef={input} value={shown} placeholder={names.show(hint)} onChange={(next) => onChange(write(text, names.store(next)))} hint={lines ? t('Use **bold** and [a link](https://example.com). Leave an empty line between paragraphs.') : undefined} />
      <div className="pfb-insert"><Select aria-label={insertLabel} value="" options={[{ value: '', label: t('Insert an answer…') }, ...names.options.filter(({ value }) => lines || (value !== 'answers' && value !== PAYMENT_LINK))]} onChange={(id) => { if (id) insert(id) }} /></div>
    </div>
  )
}

export function FollowUps({ followUps, actions, me, title, onChange }: {
  followUps: FollowUp[]; actions: readonly ActionInfo[]; me?: string; title: string; onChange: (followUps: FollowUp[], tag?: string) => void
}) {
  const t = useT()
  const { definition, types, words } = useEditor()
  const asked = ops.listQuestions(definition).map(({ question }) => question).filter(({ type }) => types.get(type)?.kind !== 'none')
  const emails = asked.filter(({ type }) => type === 'email')
  const waitingList = definition.places?.waitingList === true
  const name = (question: Question) => nameOf(question, words)
  // Also when the payment or the limits are gone, so that people see what to take out.
  const mentioned = (what: (email: EmailFollowUp) => boolean) => followUps.some((followUp) => followUp.type === 'email' && what(followUp))
  const names = answerNames(asked, name, t, { paid: Boolean(definition.payment) || mentioned(mentionsPayment), limited: canBeFull(definition) || mentioned(mentionsPlace) })
  const options = (questions: readonly Question[]) => questions.map((question) => ({ value: question.id, label: name(question) }))
  const add = (followUp: Omit<EmailFollowUp, 'id'> | Omit<ActionFollowUp, 'id'>) => onChange([...followUps, { ...followUp, id: ops.newId('f') } as FollowUp])
  const set = (index: number, changes: object, key: string) => onChange(followUps.map((followUp, at) => (at === index ? ops.patch(followUp, changes) : followUp)), `${followUps[index]!.id}:${key}`)
  const actionOf = (followUp: ActionFollowUp) => actions.find((action) => action.name === followUp.action)

  // A question that stopped fitting stays visible, so it can be replaced or cleared.
  const unfit = (input: ActionInput, id?: string) => {
    const question = asked.find((one) => one.id === id)
    if (!id || (question && fitsInput(input, question))) return []
    return [{ value: id, label: question ? t('{name} (doesn’t fit)', { name: name(question) }) : t('A question that is no longer in the form') }]
  }

  const card = (followUp: FollowUp, index: number) => {
    const email = followUp.type === 'email'
    const toVisitor = email && 'question' in followUp.to
    const heading = email ? (toVisitor ? t('Email the visitor') : t('Email your team')) : actionOf(followUp)?.label ?? t('No longer available')
    return (
      <div key={followUp.id} className="pfb-follow" role="group" aria-label={heading}>
        <div className="pfb-panel__head"><h3>{heading}</h3><IconButton icon="bin" label={t('Remove “{name}”', { name: heading })} onClick={() => onChange(followUps.toSpliced(index, 1))} /></div>
        <div className="pfb-stack">
          {email ? (
            <>
              {'question' in followUp.to
                ? <SelectRow label={t('Send it to the address in')} value={followUp.to.question} options={options(emails).concat(emails.some(({ id }) => id === (followUp.to as { question: string }).question) ? [] : { value: followUp.to.question, label: t('Choose a question') })} onChange={(question) => set(index, { to: { question } }, 'to')} hint={t('Typed answers that contain a link are left out, so nobody can use your form to send links to strangers.')} />
                : <Addresses value={followUp.to.addresses} onChange={(addresses) => set(index, { to: { addresses } }, 'to')} />}
              <TextWithAnswers label={t('Subject')} insertLabel={t('Insert an answer into the subject')} text={followUp.subject} names={names} onChange={(subject) => set(index, { subject }, 'subject')} />
              <TextWithAnswers label={t('Message')} insertLabel={t('Insert an answer into the message')} lines={7} text={followUp.message} names={names} onChange={(message) => set(index, { message }, 'message')} />
              {!toVisitor && emails.length > 0 && <SelectRow label={t('Replies go to')} value={followUp.replyTo ?? ''} options={[{ value: '', label: t('Whoever sent the email') }, ...options(emails).map((option) => ({ ...option, label: t('The answer to “{question}”', { question: option.label }) }))]} onChange={(replyTo) => set(index, { replyTo: replyTo || undefined }, 'replyTo')} />}
            </>
          ) : (
            <>
              {actionOf(followUp)?.description && <p style={{ color: 'var(--mut)' }}>{actionOf(followUp)!.description}</p>}
              {!actionOf(followUp) && <p className="pfb-problem">{t('This site no longer offers this. Remove it, or ask your developer.')}</p>}
              {actionOf(followUp)?.inputs?.map((input) => (
                <SelectRow
                  key={input.name} label={input.required ? input.label : t('{name} (optional)', { name: input.label })} value={followUp.inputs?.[input.name] ?? ''} options={[{ value: '', label: input.required ? t('Choose a question') : t('Leave empty') }, ...options(asked.filter((question) => fitsInput(input, question))), ...unfit(input, followUp.inputs?.[input.name])]}
                  onChange={(question) => set(index, { inputs: ops.patch(followUp.inputs ?? {}, { [input.name]: question || undefined }) }, input.name)}
                />
              ))}
            </>
          )}
          <div>
            {(waitingList || followUp.for) && (
              <div style={{ marginBottom: 14 }}>
                <SelectRow
                  label={t('For whom')} value={followUp.for ?? 'confirmed'} onChange={(value) => set(index, { for: value === 'confirmed' ? undefined : value }, 'for')}
                  options={[{ value: 'confirmed', label: t('Those who have a place') }, { value: 'waiting', label: t('Those who join the waiting list') }, { value: 'everyone', label: t('Everyone') }]}
                  hint={(followUp.for ?? 'confirmed') === 'confirmed' ? t('For someone on the waiting list, this happens once you give them a place.') : undefined}
                />
              </div>
            )}
            {(definition.payment || followUp.after) && followUp.for !== 'waiting' && (
              <div style={{ marginBottom: 14 }}>
                <SelectRow
                  label={t('How soon')} value={followUp.after ?? 'payment'} onChange={(value) => set(index, { after: value === 'payment' ? undefined : value }, 'after')}
                  options={[{ value: 'payment', label: t('Once they have paid') }, { value: 'sending', label: t('As soon as they send the form') }]}
                  hint={followUp.after ? t('Also for those who never pay.') : t('Right away for those who have nothing to pay.')}
                />
              </div>
            )}
            <div className="pfb-label" aria-hidden="true">{t('When')}</div>
            <RuleFields rule={followUp.when} sources={ops.listQuestions(words.definition).map(({ question }) => question).filter(({ id }) => asked.some((one) => one.id === id))} label={t('When')} sentence={(rule) => t('This happens when {rule}.', { rule })} none={t('Add a question first.')} onChange={(when) => set(index, { when }, 'when')} />
          </div>
        </div>
      </div>
    )
  }
  return (
    <div>
      {!followUps.length && <p style={{ color: 'var(--mut)' }}>{t('Responses are always kept under Responses. Add what else should happen.')}</p>}
      {followUps.map(card)}
      <div className="pfb-buttons">
        <button type="button" className="pfb-button" onClick={() => add({ type: 'email', to: { addresses: me ? [me] : [] }, subject: title.trim() ? t('New response: {form}', { form: title.trim() }) : t('New response: your form'), message: t('Someone sent the form.\n\n{{answers}}'), ...(emails[0] && { replyTo: emails[0].id }) })}>{t('Email your team')}</button>
        <button type="button" className="pfb-button" disabled={!emails.length} title={emails.length ? undefined : t('Add an email question first')} onClick={() => add({ type: 'email', to: { question: emails[0]!.id }, subject: t('Thank you, we got your answers'), message: t('Hello,\n\nThank you. This is what you sent us:\n\n{{answers}}') })}>{t('Email the visitor')}</button>
        {actions.filter(({ hidden }) => !hidden).map((action) => <button key={action.name} type="button" className="pfb-button" onClick={() => add({ type: 'action', action: action.name, inputs: guess(action, asked, name) })}>{action.label}</button>)}
      </div>
    </div>
  )
}

/** Connects inputs to questions with the same name, so there is less to pick. */
function guess(action: ActionInfo, questions: readonly Question[], name: (question: Question) => string): Record<string, string> {
  const plain = (text: string) => text.toLowerCase().replace(/^(your|the) /, '').replace(/[^\p{L}\p{N}]/gu, '')
  return Object.fromEntries((action.inputs ?? []).flatMap((input) => {
    const match = questions.find((question) => fitsInput(input, question) && ([plain(input.label), plain(input.name)].includes(plain(name(question))) || (question.type === 'email' && plain(input.name) === 'email')))
    return match ? [[input.name, match.id]] : []
  }))
}

function Addresses({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const t = useT()
  // One address per line. Empty lines are only on the screen while someone types.
  const bad = value.find((address) => address.trim() && !isEmail(address))
  return (
    <Row label={t('Send it to')} hint={t('One address per line.')} error={bad ? t('“{address}” is not an email address.', { address: bad }) : undefined}>
      {(id, describedBy) => (
        <textarea
          id={id} aria-describedby={describedBy} aria-invalid={bad ? true : undefined} className="pfb-input" rows={2} value={value.join('\n')}
          onChange={(event) => onChange(event.target.value === '' ? [] : event.target.value.split(/[\n,;]/).map((address) => address.trim()))}
          onBlur={() => { const clean = [...new Set(value.filter(Boolean))]; if (clean.length !== value.length) onChange(clean) }}
        />
      )}
    </Row>
  )
}
