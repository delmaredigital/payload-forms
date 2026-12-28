import type { Choice, Condition, Question, Rule } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf, needsValue, operatorOrder, plain, sayOperator, sayRule, takesList } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Check, Segments, Select } from './ui.js'

function ValueInput({ condition, source, onChange }: { condition: Condition; source: Question; onChange: (condition: Condition) => void }) {
  const t = useT()
  const { types, words } = useEditor()
  const kind = types.get(source.type)?.kind
  const offered = (source.settings?.choices ?? []) as Choice[]
  // A course can be over while the rule is still here.
  const gone = source.settings?.choicesFrom === undefined ? [] : [condition.value].flat().filter((id) => typeof id === 'string' && !offered.some((choice) => choice.id === id)) as string[]
  const choices: Choice[] = [...offered, ...gone.map((id) => ({ id, label: source.settings?.choices ? t('No longer offered') : '…' }))]
  const name = (choice: Choice) => plain(choice.label, words.locale, words.fallback) || t('Untitled choice')
  if (takesList(condition.operator)) {
    const picked = (condition.value ?? []) as string[]
    return (
      <div role="group" aria-label={t('Choices')} className="pfb-rule__list">
        {choices.map((choice) => (
          <Check
            key={choice.id} label={name(choice)} checked={picked.includes(choice.id)}
            // The last one stays on: a rule needs something to compare with.
            onChange={(on) => { const value = choices.map(({ id }) => id).filter((id) => (id === choice.id ? on : picked.includes(id))); if (value.length) onChange({ ...condition, value }) }}
          />
        ))}
      </div>
    )
  }
  if (kind === 'choice' || kind === 'choices') {
    return <Select aria-label={t('Choice')} value={String(condition.value ?? '')} options={[...(condition.value === undefined ? [{ value: '', label: t('Choose one') }] : []), ...choices.map((choice) => ({ value: choice.id, label: name(choice) }))]} onChange={(value) => { if (value) onChange({ ...condition, value }) }} />
  }
  if (kind === 'number') {
    return <input className="pfb-input" aria-label={t('Number')} type="number" step="any" value={typeof condition.value === 'number' ? condition.value : ''} onChange={(event) => onChange({ ...condition, value: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined })} />
  }
  return <input className="pfb-input" aria-label={t('Value')} type={kind === 'date' ? (source.type === 'time' ? 'time' : 'date') : 'text'} value={String(condition.value ?? '')} onChange={(event) => onChange({ ...condition, value: event.target.value || undefined })} />
}

/** Menus that read as a sentence, for anything that depends on answers. */
export function RuleFields({ rule, sources: earlier, onChange: set, label, sentence, none }: {
  rule: Rule | undefined; sources: readonly Question[]; onChange: (rule: Rule | undefined) => void
  label: string; /** Reads the rule out. */ sentence: (rule: string) => string; /** Said when there is no question to base a rule on. */ none: string
}) {
  const t = useT()
  const { types, words } = useEditor()
  const latest = earlier.at(-1)
  const setCondition = (index: number, condition: Condition) => rule && set({ ...rule, conditions: rule.conditions.map((old, at) => (at === index ? condition : old)) })

  return (
    <>
      <Segments
        wide label={label} value={rule ? 'when' : 'always'} options={[{ value: 'always', label: t('Always') }, { value: 'when', label: t('Only when…') }]}
        onChange={(value) => { if (value === 'always') set(undefined); else if (latest && !rule) set({ match: 'all', conditions: [ops.startCondition(latest, types)] }) }}
      />
      {!latest && !rule && <p className="pfb-hint">{none}</p>}
      {rule && rule.conditions.length > 1 && (
        <div style={{ marginTop: 12 }}>
          <Select aria-label={t('How conditions combine')} value={rule.match} options={[{ value: 'all', label: t('When all of these are true') }, { value: 'any', label: t('When any of these is true') }]} onChange={(match) => set({ ...rule, match: match as Rule['match'] })} />
        </div>
      )}
      {rule?.conditions.map((condition, index) => {
        const source = earlier.find((question) => question.id === condition.question)
        const kind = (source && types.get(source.type)?.kind) ?? 'none'
        const choices = (source?.settings?.choices ?? []) as Choice[]
        // The question can have become another kind since.
        const fits = operatorOrder[kind].includes(condition.operator)
        // Without choices, there is nothing to compare with.
        const comparable = (kind !== 'choice' && kind !== 'choices') || choices.length > 0
        return (
          <div key={index} className="pfb-rule" role="group" aria-label={t('Condition {number}', { number: index + 1 })}>
            <Select
              aria-label={t('Question')} value={condition.question} options={[...(source ? [] : [{ value: condition.question, label: t('Choose a question') }]), ...earlier.map((question) => ({ value: question.id, label: nameOf(question, words) }))]}
              onChange={(value) => { const next = earlier.find((question) => question.id === value); if (next) setCondition(index, ops.startCondition(next, types)) }}
            />
            {source && (
              <Select
                aria-label={t('Condition')} value={fits ? condition.operator : ''} options={[...(fits ? [] : [{ value: '', label: t('Choose a condition') }]), ...operatorOrder[kind].filter((operator) => !needsValue(operator) || comparable || operator === condition.operator).map((operator) => ({ value: operator, label: sayOperator(operator, t) }))]}
                onChange={(value) => {
                  if (!value) return
                  const operator = value as Condition['operator']
                  const old = Array.isArray(condition.value) ? condition.value[0] : condition.value
                  const first = kind === 'choice' || kind === 'choices' ? old ?? choices[0]?.id : old
                  setCondition(index, ops.patch({ question: condition.question, operator } as Condition, { value: !needsValue(operator) ? undefined : takesList(operator) ? (first === undefined ? undefined : [String(first)]) : first }))
                }}
              />
            )}
            {source && fits && needsValue(condition.operator) && <ValueInput condition={condition} source={source} onChange={(next) => setCondition(index, next)} />}
            {rule.conditions.length > 1 && <button type="button" className="pfb-link" onClick={() => set({ ...rule, conditions: rule.conditions.filter((_, at) => at !== index) })}>{t('Remove this condition')}</button>}
          </div>
        )
      })}
      {rule && latest && (
        <>
          <button type="button" className="pfb-link" style={{ marginTop: 8 }} onClick={() => set({ ...rule, conditions: [...rule.conditions, ops.startCondition(latest, types)] })}>{t('Add a condition')}</button>
          <p className="pfb-sentence">{sentence(sayRule(rule, words))}</p>
        </>
      )}
    </>
  )
}

/** Sets when a page or question is shown. */
export function RuleEditor({ id, rule, what }: { id: string; rule: Rule | undefined; what: 'question' | 'page' }) {
  const t = useT()
  const { definition, types, words, edit, select } = useEditor()
  const users = ops.dependents(definition, id)
  return (
    <div>
      <h3>{t('When to show it')}</h3>
      <RuleFields
        rule={rule} sources={ops.earlierQuestions(words.definition, id, types)} label={t('When to show it')} sentence={(rule) => (what === 'page' ? t('This page shows when {rule}.', { rule }) : t('This question shows when {rule}.', { rule }))} none={t('There’s nothing before this to base a rule on.')}
        onChange={(showWhen) => edit((form) => (what === 'page' ? ops.updatePage(form, id, { showWhen }) : ops.updateQuestion(form, id, { showWhen })), `rule:${id}`)}
      />
      {users.length > 0 && (
        <p className="pfb-used">
          {t.rich('This answer is used by {names}', { names: users.map((user, index) => <span key={user.id}>{index > 0 && ', '}<button type="button" className="pfb-link" onClick={() => select(user.id)}>{plain(user.label, words.locale, words.fallback) || t('Untitled')}</button></span>) })}
        </p>
      )}
    </div>
  )
}
