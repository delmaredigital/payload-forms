import { LIMITS, placeLimits } from '../core/index.js'
import { useEditor } from './editor.js'
import * as ops from './ops.js'
import { Check, NumberRow, SelectRow } from './ui.js'

/** How many people can sign up, and what happens when it's full. */
export function PlacesSettings() {
  const { definition, types, edit, read } = useEditor()
  const { places = {} } = definition
  const set = (changes: Parameters<typeof ops.setPlaces>[1], tag?: string) => edit((form) => ops.setPlaces(form, changes, types), tag)
  const counts = ops.listQuestions(definition).filter(({ question }) => question.type === 'number' || question.id === places.countBy)
  return (
    <section>
      <h2>Places</h2>
      <div className="pfb-stack">
        <div style={{ maxWidth: 260 }}>
          <NumberRow
            label="How many places there are" min={1} max={LIMITS.places} placeholder="No limit" value={places.max}
            onChange={(max) => { if (max === undefined || (Number.isInteger(max) && max >= 1 && max <= LIMITS.places)) set({ max }, 'places') }}
          />
        </div>
        {placeLimits(definition).size === 0 ? <p className="pfb-hint">The form closes when it’s full. A single choice, such as one day of a course, can have places of its own: open that question under Build.</p> : (
          <>
            <SelectRow
              label="Each response takes" value={places.countBy ?? ''} onChange={(countBy) => set({ countBy: countBy || undefined })}
              options={[{ value: '', label: 'One place' }, ...counts.map(({ question: { id, label } }) => ({ value: id, label: `The answer to “${read(label).value || read(label).hint || 'Untitled'}”` }))]}
              hint={counts.length ? 'The answer has to include the person who sends the form.' : 'To let someone bring others, add a question of the kind Number that asks how many people are coming.'}
            />
            <Check label="Offer a waiting list" checked={places.waitingList === true} onChange={(on) => set({ waitingList: on || undefined })} hint="When it’s full, people can still send the form. You decide who gets a place that comes free." />
            <Check label="Show how many places are left" checked={places.showLeft === true} onChange={(on) => set({ showLeft: on || undefined })} />
          </>
        )}
      </div>
    </section>
  )
}
