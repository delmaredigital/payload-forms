import { canCalculate, MAX_PARTS, resolveText, type CalculationPart, type CalculationSettings as Settings, type Choice, type Question } from '../core/index.js'
import { useEditor } from './editor.js'
import { nameOf, plain } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { IconButton, NumberRow, SelectRow, TextRow } from './ui.js'

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'JPY', 'INR', 'BRL', 'MXN', 'ZAR']

/** The prices of choices from a collection, which are changed there. */
function PricesOf({ from }: { from: string }) {
  const t = useT()
  const { offered, words } = useEditor()
  const { choices, problem } = offered[from] ?? {}
  const free = choices?.filter(({ price }) => price === undefined).map(({ label }) => plain(label, words.locale, words.fallback))
  return (
    <>
      <p className="pfb-hint">{!choices && !problem ? t('Loading…') : choices && !choices.length ? t('No choices are available right now.') : t('Each choice counts with its price in the collection.')}</p>
      {problem && <p className="pfb-problem">{t.message(problem)}</p>}
      {free && free.length > 0 && <p className="pfb-problem">{t('No usable price, so visitors can’t choose it here: {names}', { names: free.join(', ') })}</p>}
    </>
  )
}

/** What a calculation adds up, one question after the other. */
export function CalculationPanel({ question }: { question: Question }) {
  const t = useT()
  const { definition, types, edit, words, read, write } = useEditor()
  const settings = (question.settings ?? {}) as Settings
  const parts = settings.parts ?? []
  const earlier = ops.earlierQuestions(definition, question.id, types).filter(({ type }) => canCalculate(types.get(type)?.kind))
  const numbers = earlier.filter(({ type }) => types.get(type)?.kind === 'number')
  const set = (changes: Partial<Settings>, tag?: string) => edit((form) => ops.setCalculation(form, question.id, changes), tag && `${tag}:${question.id}`)
  const change = (index: number, changes: Partial<CalculationPart>, tag?: string) => set({ parts: parts.with(index, ops.patch(parts[index]!, changes)) }, tag && `${tag}:${index}`)
  const option = (one: Question) => ({ value: one.id, label: nameOf(one, words) })
  const free = earlier.find(({ id }) => !parts.some((part) => part.question === id)) ?? earlier[0]
  return (
    <div className="pfb-stack">
      {!earlier.length && <p className="pfb-note">{t('It calculates with choices, numbers, ratings and checkboxes that come before it. Add one first.')}</p>}
      {parts.map((part, index) => {
        const source = earlier.find(({ id }) => id === part.question)
        const kind = source && types.get(source.type)?.kind
        const choices = kind === 'choice' || kind === 'choices' ? (source!.settings?.choices ?? []) as Choice[] : undefined
        const from = source?.settings?.choicesFrom as string | undefined
        const name = source ? nameOf(source, words) : ''
        const multipliers = numbers.filter(({ id }) => id !== part.question)
        return (
          <fieldset key={index} className="pfb-part">
            <legend className="pfb-sr">{name || t('Part {number}', { number: index + 1 })}</legend>
            <div className="pfb-part__top">
              <SelectRow
                label={index ? t('And add') : t('Add up')} value={part.question} options={[...(source ? [] : [{ value: part.question, label: t('Choose a question') }]), ...earlier.map(option)]}
                onChange={(id) => change(index, { question: id, each: undefined, values: undefined, ...(part.times === id && { times: undefined }) })}
              />
              <IconButton icon="close" label={name ? t('Remove {name}', { name }) : t('Remove part {number}', { number: index + 1 })} onClick={() => set({ parts: parts.toSpliced(index, 1) })} />
            </div>
            {from !== undefined && <PricesOf from={from} />}
            {from === undefined && choices?.map((choice, at) => (
              <label key={choice.id} className="pfb-worth">
                <span>{resolveText(choice.label, words.locale, words.fallback) || t('Choice {number}', { number: at + 1 })}</span>
                <input
                  className="pfb-input" type="number" step="any" placeholder="0" value={part.values?.[choice.id] ?? ''}
                  onChange={({ target }) => {
                    const { [choice.id]: _, ...rest } = part.values ?? {}
                    if (target.value === '') change(index, { values: Object.keys(rest).length ? rest : undefined }, `worth-${choice.id}`)
                    else if (Number.isFinite(target.valueAsNumber)) change(index, { values: { ...rest, [choice.id]: target.valueAsNumber } }, `worth-${choice.id}`)
                  }}
                />
              </label>
            ))}
            {kind === 'number' && <NumberRow label={t('Each one counts')} step="any" placeholder="1" value={part.each} onChange={(each) => change(index, { each }, 'each')} />}
            {kind === 'boolean' && <NumberRow label={t('If it’s checked')} step="any" placeholder="1" value={part.each} onChange={(each) => change(index, { each }, 'each')} />}
            {(multipliers.length > 0 || part.times) && <SelectRow label={t('Multiply by')} value={part.times ?? ''} options={[{ value: '', label: t('Nothing') }, ...multipliers.map(option)]} onChange={(times) => change(index, { times: times || undefined })} />}
          </fieldset>
        )
      })}
      {free && parts.length < MAX_PARTS && <button type="button" className="pfb-link" onClick={() => set({ parts: [...parts, { question: free.id }] })}>{parts.length ? t('Add another question') : t('Choose what to add up')}</button>}
      <NumberRow label={t('Start with')} step="any" placeholder="0" value={settings.start} onChange={(start) => set({ start }, 'start')} hint={t('A fixed amount that’s always added.')} />
      <div className="pfb-pair">
        <SelectRow label={t('Shown as')} value={settings.currency ?? ''} options={[{ value: '', label: t('A number') }, ...[...new Set([...CURRENCIES, ...(settings.currency ? [settings.currency] : [])])].map((code) => ({ value: code, label: code }))]} onChange={(currency) => set({ currency: currency || undefined, ...(currency && { unit: undefined }) })} />
        <SelectRow label={t('Decimals')} value={String(settings.decimals ?? '')} options={[{ value: '', label: t('As needed') }, ...[0, 1, 2, 3, 4].map((count) => ({ value: String(count), label: String(count) }))]} onChange={(count) => set({ decimals: count === '' ? undefined : Number(count) })} />
      </div>
      {!settings.currency && <TextRow label={t('After the number')} value={read(settings.unit).value} placeholder={read(settings.unit).hint || t('Such as “points”')} onChange={(value) => set({ unit: write(settings.unit, value) || undefined }, 'unit')} />}
    </div>
  )
}
