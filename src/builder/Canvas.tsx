import { useEffect, useRef, useState } from 'react'
import { resolveText, type Confirmation, type Question } from '../core/index.js'
import { DoneAction, Frame, Screen, StepView } from '../react/stage.js'
import { useEditor } from './editor.js'
import { iconFor, labelFor, nameOf, sayRule, startChoices, startLabels, typeInfo } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Icon, isNarrow } from './ui.js'

const withSettings = (question: Question, settings?: Record<string, unknown>): Question => (settings ? { ...question, settings: { ...question.settings, ...structuredClone(settings) } } : question)

export function TypePicker({ onPick }: { onPick: (type: string) => void }) {
  const t = useT()
  const { types, typeOptions } = useEditor()
  const custom = [...types.keys()].filter((name) => !typeInfo.some((info) => info.name === name))
  const groups = [...new Set(typeInfo.map(({ group }) => group))].map((group) => ({ group: t(group), names: typeInfo.filter((info) => info.group === group && types.has(info.name)).map(({ name }) => name) }))
  if (custom.length) groups.push({ group: t('Your own'), names: custom })
  return groups.map(({ group, names }) => (
    <div key={group} className="pfb-types__group">
      <h3>{group}</h3>
      <div className="pfb-types__grid">{names.map((name) => <button key={name} type="button" onClick={() => onPick(name)}><Icon name={iconFor(name)} />{labelFor(name, typeOptions, t)}</button>)}</div>
    </div>
  ))
}

/** The page being edited, looking as it will for visitors. Clicking a question opens its settings. */
export function Canvas() {
  const t = useT()
  const { definition, context, words, fonts, selected, select, edit, typeOptions, offered } = useEditor()
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const place = ops.findQuestion(definition, selected)
  const page = place?.page ?? ops.findPage(definition, selected) ?? definition.pages[0]!
  // As visitors get it, with what the collections offer.
  const { questions } = ops.findPage(words.definition, page.id)!
  const stacks = Object.fromEntries(Object.entries(fonts).map(([name, { stack }]) => [name, stack]))
  const root = useRef<HTMLDivElement>(null)
  // On a phone this would scroll the whole page, away from the top as soon as it opens.
  useEffect(() => { if (!isNarrow()) root.current?.querySelector('.pfb-q[data-on=true]')?.scrollIntoView({ block: 'nearest' }) }, [selected])

  if (selected === 'welcome' || selected === 'confirmation') {
    const screen: Confirmation = definition[selected] ?? {}
    const texts = context.texts
    return (
      <div className="pfb-canvas" ref={root}>
        <Frame design={definition.design} look={screen} context={context} fonts={stacks}>
          <div inert>
            {selected === 'welcome'
              ? <Screen screen={screen} context={context} action={<span className="pf__button">{resolveText(screen.button, context.locale, context.fallbackLocale) || texts('start')}</span>} />
              : <Screen screen={screen} context={context} title={texts('thanksTitle')} message={screen.title ? undefined : texts('thanksMessage')} action={<DoneAction screen={screen} context={context} />} />}
          </div>
        </Frame>
      </div>
    )
  }

  const rule = place?.question.showWhen ?? (place ? undefined : page.showWhen)
  const sources = new Set(rule?.conditions.map(({ question }) => question))
  const add = (type: string) => {
    const question = withSettings(ops.startQuestion(type, t(startLabels[type] ?? 'New question'), startChoices(t)), typeOptions[type]?.settings)
    // After the selected question, or at the end when the page itself is selected.
    edit((form) => ops.addQuestion(form, question, page.id, place && place.page.id === page.id ? place.index + 1 : undefined))
    select(question.id)
    setAdding(false)
  }
  return (
    <div className="pfb-canvas" ref={root}>
      <Frame design={definition.design && { ...definition.design, display: 'page' }} look={page} context={context} fonts={stacks}>
        {page.showWhen && <div><button type="button" className="pfb-tag" style={{ border: 0 }} onClick={() => select(page.id)}>{t('Page shows when {rule}', { rule: sayRule(page.showWhen, words) })}</button></div>}
        <StepView
          step={{ page, questions: ops.withPlaceholders(questions, offered) }} values={{}} errors={{}} onAnswer={() => {}} context={context}
          wrap={(question, field) => (
            <div key={question.id} className="pfb-q" data-half={question.width === 'half'} data-on={question.id === selected} data-source={sources.has(question.id)}>
              {question.hidden && <div className="pfb-tag">{question.link ? t('Hidden from visitors. A link answers it.') : t('Hidden from visitors')}</div>}
              {question.showWhen && <div className="pfb-tag">{t('Shows when {rule}', { rule: sayRule(question.showWhen, words) })}</div>}
              {sources.has(question.id) && <div className="pfb-tag">{t('This answer decides')}</div>}
              <div inert>{field}</div>
              <button type="button" className="pfb-q__pick" aria-label={t('Edit “{name}”', { name: nameOf(question, words) })} aria-pressed={question.id === selected} onClick={() => select(question.id)} />
            </div>
          )}
        />
        {!page.questions.length && <p className="pf__help" style={{ marginTop: 20 }}>{t('This page is empty. Visitors skip it until you add a question.')}</p>}
      </Frame>
      <div className="pfb-types">
        <button type="button" ref={addButton} className="pfb-add" aria-expanded={adding} onClick={() => setAdding(!adding)}>{place ? t('Add a question after this one') : t('Add a question')}</button>
        {adding && <TypePicker onPick={add} />}
      </div>
    </div>
  )
}
