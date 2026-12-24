import { LIMITS, placeLimits } from '../core/index.js'
import { useEditor } from './editor.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Check, NumberRow, SelectRow, TextRow } from './ui.js'

/** How many people can sign up, and what happens when it's full. */
export function PlacesSettings() {
  const t = useT()
  const { definition, types, edit, read, write, context } = useEditor()
  const { places = {} } = definition
  const set = (changes: Parameters<typeof ops.setPlaces>[1], tag?: string) => edit((form) => ops.setPlaces(form, changes, types), tag)
  const setWaiting = (key: 'title' | 'message') => (value: string) => edit((form) => {
    const waiting = ops.patch(form.places?.waiting ?? {}, { [key]: write(form.places?.waiting?.[key], value) || undefined })
    return ops.setPlaces(form, { waiting: Object.keys(waiting).length ? waiting : undefined }, types)
  }, `waiting:${key}`)
  const counts = ops.listQuestions(definition).filter(({ question }) => (question.type === 'number' && !question.restricted) || question.id === places.countBy)
  return (
    <section>
      <h2>{t('Places')}</h2>
      <div className="pfb-stack">
        <div style={{ maxWidth: 260 }}>
          <NumberRow
            label={t('How many places there are')} min={1} max={LIMITS.places} placeholder={t('No limit')} value={places.max}
            onChange={(max) => { if (max === undefined || (Number.isInteger(max) && max >= 1 && max <= LIMITS.places)) set({ max }, 'places') }}
          />
        </div>
        {placeLimits(definition).size === 0 ? <p className="pfb-hint">{t('The form closes when it’s full. A single choice, such as one day of a course, can have places of its own: open that question under Build.')}</p> : (
          <>
            <SelectRow
              label={t('Each response takes')} value={places.countBy ?? ''} onChange={(countBy) => set({ countBy: countBy || undefined })}
              options={[{ value: '', label: t('One place') }, ...counts.map(({ question: { id, label } }) => ({ value: id, label: t('The answer to “{question}”', { question: read(label).value || read(label).hint || t('Untitled') }) }))]}
              hint={places.countBy ? t('The answer has to include the person who sends the form.') : counts.length ? undefined : t('To let someone bring others, add a question of the kind Number that asks how many people are coming.')}
            />
            <Check label={t('Offer a waiting list')} checked={places.waitingList === true} onChange={(on) => set({ waitingList: on || undefined })} hint={t('When it’s full, people can still send the form. You decide who gets a place that comes free.')} />
            {places.waitingList && (
              <>
                <TextRow label={t('What someone on the waiting list sees')} value={read(places.waiting?.title).value} placeholder={read(places.waiting?.title).hint || context.texts('waitingTitle')} onChange={setWaiting('title')} />
                <TextRow label={t('Text under it')} lines={3} value={read(places.waiting?.message).value} placeholder={read(places.waiting?.message).hint || (places.waiting?.title ? t('Optional') : context.texts('waitingMessage'))} onChange={setWaiting('message')} />
              </>
            )}
            <Check label={t('Show how many places are left')} checked={places.showLeft === true} onChange={(on) => set({ showLeft: on || undefined })} />
          </>
        )}
      </div>
    </section>
  )
}
