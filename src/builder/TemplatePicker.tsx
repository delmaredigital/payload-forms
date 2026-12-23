import { useLayoutEffect, useRef, useState } from 'react'
import { createQuestionTypes, defaultQuestionTypes, evaluateForm, getSteps, resolveText, type FormDefinition, type QuestionType, type Stage } from '../core/index.js'
import type { FormContext } from '../react/fields.js'
import { Frame, Screen, StepView } from '../react/stage.js'
import { createTexts } from '../react/texts.js'
import type { Template } from '../templates/index.js'
import * as ops from './ops.js'
import { builderStyles } from './styles.js'
import { DraftForm, type DraftFormProps } from './DraftForm.js'
import { useT } from './translate.js'
import { Select } from './ui.js'

/** The first thing a visitor would see, drawn small. */
export function Cover({ definition, context, fonts }: { definition: FormDefinition; context: FormContext; fonts: Record<string, string> }) {
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const element = box.current!
    const fit = () => element.style.setProperty('--pfb-scale', String(element.clientWidth / 960))
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const { welcome, design } = definition
  const step = getSteps(definition, evaluateForm(definition, {}, context.types))[0]
  return (
    <span className="pfb-card__cover" ref={box} aria-hidden="true">
      <div inert>
        <Frame design={design} look={welcome ?? step?.page} context={context} fonts={fonts} className="pfb-cover">
          {welcome ? <Screen screen={welcome} context={context} action={<span className="pf__button">{resolveText(welcome.button) || context.texts('start')}</span>} />
            : step && <StepView step={step} display={design?.display} values={{}} errors={{}} onAnswer={() => {}} context={context} />}
        </Frame>
      </div>
    </span>
  )
}

/** What a template brings besides what visitors see. */
export type TemplateRest = Pick<Template, 'followUps' | 'extensions'> & { stages?: Stage[] }

export interface TemplatePickerProps {
  templates: readonly Template[]
  /** Forms the team saved as templates. */
  own?: readonly { id: string | number; name: string; definition: FormDefinition; rest?: TemplateRest }[]
  onPick: (name: string, definition: FormDefinition, rest?: TemplateRest) => void
  /** Asks the site's model for a draft. Without it, there is only the list. */
  draft?: DraftFormProps['draft']
  busy?: boolean
  error?: string
  origin?: string
  questionTypes?: readonly QuestionType[]
  components?: FormContext['components']
  fonts: Record<string, string>
}

export function TemplatePicker({ templates, own = [], onPick, draft, busy, error, origin, questionTypes, components, fonts }: TemplatePickerProps) {
  const t = useT()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const cards = [
    ...own.map(({ id, name, definition, rest }) => ({ key: `own:${id}`, name, description: t('Saved by your team'), category: t('Your team’s'), definition, rest })),
    ...templates.map((template) => ({ ...template, key: template.id, rest: { followUps: template.followUps, extensions: template.extensions } as TemplateRest })),
  ].filter((card) => (!category || card.category === category) && `${card.name} ${card.description} ${card.category}`.toLowerCase().includes(search.trim().toLowerCase()))
  const categories = [...(own.length ? [t('Your team’s')] : []), ...new Set(templates.map((template) => template.category as string))]
  const context = (definition: FormDefinition): FormContext => ({ origin, components, texts: createTexts(), types: ops.typesFor(definition, questionTypes ? createQuestionTypes(questionTypes) : defaultQuestionTypes) })
  return (
    <div className="pfb pfb-start">
      <style href="payload-forms-builder" precedence="medium">{builderStyles}</style>
      <div className="pfb-start__head">
        <div><h2>{t('Start a form')}</h2><p>{draft ? t('Describe what you need, or pick the closest one. You can change everything about it.') : t('Pick the closest one. You can change everything about it.')}</p></div>
        <div className="pfb-start__tools">
          <input className="pfb-input" type="search" aria-label={t('Search templates')} placeholder={t('Search templates')} value={search} onChange={(event) => setSearch(event.target.value)} />
          <Select aria-label={t('Category')} value={category} options={[{ value: '', label: t('All categories') }, ...categories.map((name) => ({ value: name, label: name }))]} onChange={setCategory} />
        </div>
      </div>
      {error && <p role="alert" className="pfb-problem" style={{ marginBottom: 16 }}>{error}</p>}
      {draft && <DraftForm draft={draft} busy={busy} onUse={onPick} cover={(definition) => <Cover definition={definition} context={context(definition)} fonts={fonts} />} />}
      <div className="pfb-cards">
        {cards.map((card) => (
          <button key={card.key} type="button" className="pfb-card" disabled={busy} onClick={() => onPick(card.key === 'blank' ? '' : card.name, card.definition, card.rest)}>
            <Cover definition={card.definition} context={context(card.definition)} fonts={fonts} /><b>{card.name}</b><span className="pfb-card__text">{card.description}</span>
          </button>
        ))}
      </div>
      {!cards.length && <p role="status">{t('No template matches. Try another word, or start with a blank form.')}</p>}
    </div>
  )
}
