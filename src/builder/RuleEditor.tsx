import type { Choice, Condition, Question, Rule } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf, needsValue, operatorOrder, plain, sayOperator, sayRule, takesList } from './meta.js'
import * as ops from './ops.js'
import { Check, Segments, Select } from './ui.js'

function ValueInput({ condition, source, onChange }: { condition: Condition; source: Question; onChange: (condition: Condition) => void }) {
  const { types, words } = useEditor()
  const kind = types.get(source.type)?.kind
  const choices = (source.settings?.choices ?? []) as Choice[]
  const name = (choice: Choice) => plain(choice.label, words.locale, words.fallback) || 'Untitled choice'
  if (takesList(condition.operator)) {
    const picked = condition.value as string[]
    return (
      <div role="group" aria-label="Choices" className="pfb-rule__list">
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
    return <Select aria-label="Choice" value={String(condition.value ?? '')} options={choices.map((choice) => ({ value: choice.id, label: name(choice) }))} onChange={(value) => onChange({ ...condition, value })} />
  }
  if (kind === 'number') {
    return <input className="pfb-input" aria-label="Number" type="number" step="any" value={typeof condition.value === 'number' ? condition.value : ''} onChange={(event) => onChange({ ...condition, value: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined })} />
  }
  return <input className="pfb-input" aria-label="Value" type={kind === 'date' ? (source.type === 'time' ? 'time' : 'date') : 'text'} value={String(condition.value ?? '')} onChange={(event) => onChange({ ...condition, value: event.target.value || undefined })} />
}

/** Sets when a page or question is shown, in menus that read as a sentence. */
export function RuleEditor({ id, rule, what }: { id: string; rule: Rule | undefined; what: 'question' | 'page' }) {
  const { definition, types, words, edit, select } = useEditor()
  const earlier = ops.earlierQuestions(definition, id, types)
  const set = (showWhen: Rule | undefined) => edit((form) => (what === 'page' ? ops.updatePage(form, id, { showWhen }) : ops.updateQuestion(form, id, { showWhen })), `rule:${id}`)
  const users = ops.dependents(definition, id)
  const latest = earlier.at(-1)
  const setCondition = (index: number, condition: Condition) => rule && set({ ...rule, conditions: rule.conditions.map((old, at) => (at === index ? condition : old)) })

  return (
    <div>
      <h3>When to show it</h3>
      <Segments
        wide label="When to show it" value={rule ? 'when' : 'always'} options={[{ value: 'always', label: 'Always' }, { value: 'when', label: 'Only when…' }]}
        onChange={(value) => { if (value === 'always') set(undefined); else if (latest && !rule) set({ match: 'all', conditions: [ops.startCondition(latest, types)] }) }}
      />
      {!latest && !rule && <p className="pfb-hint">There’s nothing before this to base a rule on.</p>}
      {rule && rule.conditions.length > 1 && (
        <div style={{ marginTop: 12 }}>
          <Select aria-label="How conditions combine" value={rule.match} options={[{ value: 'all', label: 'When all of these are true' }, { value: 'any', label: 'When any of these is true' }]} onChange={(match) => set({ ...rule, match: match as Rule['match'] })} />
        </div>
      )}
      {rule?.conditions.map((condition, index) => {
        const source = earlier.find((question) => question.id === condition.question)
        const kind = (source && types.get(source.type)?.kind) ?? 'none'
        const choices = (source?.settings?.choices ?? []) as Choice[]
        return (
          <div key={index} className="pfb-rule" role="group" aria-label={`Condition ${index + 1}`}>
            <Select
              aria-label="Question" value={condition.question} options={[...(source ? [] : [{ value: condition.question, label: 'Choose a question' }]), ...earlier.map((question) => ({ value: question.id, label: nameOf(question, words) }))]}
              onChange={(value) => { const next = earlier.find((question) => question.id === value); if (next) setCondition(index, ops.startCondition(next, types)) }}
            />
            {source && (
              <Select
                aria-label="Condition" value={condition.operator} options={operatorOrder[kind].map((operator) => ({ value: operator, label: sayOperator(operator) }))}
                onChange={(value) => {
                  const operator = value as Condition['operator']
                  const old = Array.isArray(condition.value) ? condition.value[0] : condition.value
                  const first = kind === 'choice' || kind === 'choices' ? old ?? choices[0]?.id : old
                  setCondition(index, ops.patch({ question: condition.question, operator } as Condition, { value: !needsValue(operator) ? undefined : takesList(operator) ? [String(first)] : first }))
                }}
              />
            )}
            {source && needsValue(condition.operator) && <ValueInput condition={condition} source={source} onChange={(next) => setCondition(index, next)} />}
            {rule.conditions.length > 1 && <button type="button" className="pfb-link" onClick={() => set({ ...rule, conditions: rule.conditions.filter((_, at) => at !== index) })}>Remove this condition</button>}
          </div>
        )
      })}
      {rule && latest && (
        <>
          <button type="button" className="pfb-link" style={{ marginTop: 8 }} onClick={() => set({ ...rule, conditions: [...rule.conditions, ops.startCondition(latest, types)] })}>Add a condition</button>
          <p className="pfb-sentence">This {what} shows when {sayRule(rule, words)}.</p>
        </>
      )}
      {users.length > 0 && (
        <p className="pfb-used">
          {users.length === 1 ? 'One rule looks' : `${users.length} rules look`} at this answer:{' '}
          {users.map((user, index) => <span key={user.id}>{index > 0 && ', '}<button type="button" className="pfb-link" onClick={() => select(user.id)}>{plain(user.label, words.locale, words.fallback) || 'Untitled'}</button></span>)}
        </p>
      )}
    </div>
  )
}
