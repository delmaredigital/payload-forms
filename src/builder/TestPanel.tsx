import { formatMoney, linkedQuestions, paymentDue, type Evaluation, type Given } from '../core/index.js'
import { useEditor } from './editor.js'
import { LinkFields } from './Links.js'
import { explain, nameOf, plain, sayAnswer } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'

/** What the rules did with the answers so far, and what sending them would store. */
export function TestPanel({ seen, given, onGiven, onRestart }: { seen: Evaluation; given: Given; onGiven: (given: Given) => void; onRestart: () => void }) {
  const t = useT()
  const { words, types } = useEditor()
  const { definition } = words
  const log = definition.pages.flatMap((page, index) => [
    ...(page.showWhen ? [{ id: page.id, name: plain(page.title, words.locale, words.fallback) || t('Page {number}', { number: index + 1 }), shown: seen.pages.has(page.id), rule: page.showWhen }] : []),
    ...page.questions.flatMap((question) => (question.showWhen ? [{ id: question.id, name: nameOf(question, words), shown: seen.questions.has(question.id), rule: question.showWhen }] : [])),
  ])
  const due = paymentDue(definition, seen.answers)
  const stored = ops.listQuestions(definition).filter(({ question }) => question.id in seen.answers)
  return (
    <>
      <div className="pfb-panel__head"><h2>{t('What’s happening')}</h2><button type="button" className="pfb-link" onClick={onRestart}>{t('Start over')}</button></div>
      <p style={{ color: 'var(--mut)', margin: '4px 0 16px' }}>{t('Answer the form as a visitor would. Nothing is sent or stored.')}</p>
      {log.map(({ id, name, shown, rule }) => (
        <div key={id} className="pfb-log" data-rule={shown}>
          <div className="pfb-log__top"><span>{name}</span><span>{shown ? t('Shown') : t('Hidden')}</span></div>
          <p>{explain(rule, shown, seen, words)}</p>
        </div>
      ))}
      {!log.length && <p className="pfb-log">{t('This form has no rules, so everyone sees every question.')}</p>}
      {linkedQuestions(definition).length > 0 && (
        <>
          <h3 style={{ marginTop: 24 }}>{t('What the link says')}</h3>
          <div className="pfb-stack"><LinkFields given={given} onChange={onGiven} /></div>
        </>
      )}
      <h3 style={{ marginTop: 24 }}>{t('What would be stored')}</h3>
      {stored.length ? (
        <dl className="pfb-stored">{stored.map(({ question }) => <div key={question.id}><dt>{nameOf(question, words)}</dt><dd>{sayAnswer(question, seen.answers[question.id], types, t, words.locale)}</dd></div>)}</dl>
      ) : <p style={{ color: 'var(--mut)' }}>{t('No answers yet.')}</p>}
      {definition.payment && (
        <>
          <h3 style={{ marginTop: 24 }}>{t('What they would pay')}</h3>
          <p>{due && 'amount' in due ? formatMoney(due.amount, due.currency, t.locale) : due ? t('This amount can’t be paid.') : t('Nothing. The form is sent without a payment.')}</p>
        </>
      )}
    </>
  )
}
