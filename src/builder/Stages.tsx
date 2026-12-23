import { useLayoutEffect, useRef } from 'react'
import { MAX_STAGES, type Stage } from '../core/index.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Check, IconButton } from './ui.js'

/** The steps a team moves responses through, between "new" and "done". */
export function Stages({ stages, onChange }: { stages: readonly Stage[]; onChange: (stages: Stage[], tag?: string) => void }) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  /** Whose name to go to after the next render. Empty for the button that adds one. */
  const next = useRef<string | undefined>(undefined)
  const addButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (next.current === undefined) return
    const field = next.current && list.current?.querySelector<HTMLElement>(`[data-stage="${CSS.escape(next.current)}"]`)
    ;(field || addButton.current)?.focus()
    next.current = undefined
  })
  const add = () => {
    const stage = { id: ops.newId('s'), name: '' }
    next.current = stage.id
    onChange([...stages, stage])
  }
  const up = (index: number) => {
    // At the top, its button can't take the focus anymore.
    if (index === 1) next.current = stages[index]!.id
    onChange(stages.toSpliced(index - 1, 2, stages[index]!, stages[index - 1]!))
  }
  const remove = (index: number) => {
    next.current = (stages[index + 1] ?? stages[index - 1])?.id ?? ''
    onChange(stages.toSpliced(index, 1))
  }
  return (
    <div className="pfb-stack">
      <p className="pfb-hint">{t('Every response starts as “New”, and you can mark it as “Done”. Add the steps between, such as “Interview”, if your team needs them.')}</p>
      {stages.length > 0 && (
        <div className="pfb-stages" ref={list}>
          {stages.map((stage, index) => {
            const change = (changes: Partial<Stage>, tag?: string) => onChange(stages.with(index, ops.patch(stage, changes)), tag)
            const { name } = stage
            const number = { number: index + 1 }
            return (
              <div key={stage.id} className="pfb-stagerow" role="group" aria-label={t('Stage {number}', number)}>
                <input data-stage={stage.id} className="pfb-input" type="text" maxLength={60} aria-label={t('Name of stage {number}', number)} placeholder={t('Such as “Interview”')} value={stage.name} aria-invalid={stage.name.trim() ? undefined : true} onChange={(event) => change({ name: event.target.value }, `stage:${stage.id}`)} />
                <Check label={t('Finished')} checked={stage.done === true} onChange={(on) => change({ done: on || undefined })} />
                <IconButton icon="up" label={name ? t('Move {name} up', { name }) : t('Move stage {number} up', number)} disabled={index === 0} onClick={() => up(index)} />
                <IconButton icon="close" label={name ? t('Remove {name}', { name }) : t('Remove stage {number}', number)} onClick={() => remove(index)} />
              </div>
            )
          })}
        </div>
      )}
      {stages.length < MAX_STAGES && <div><button ref={addButton} type="button" className="pfb-link" onClick={add}>{stages.length ? t('Add another stage') : t('Add a stage')}</button></div>}
      {stages.length > 0 && <p className="pfb-hint">{t('“Finished” is for stages where nothing is left to do, such as “Hired” or “Declined”. Responses in a stage you remove stay in progress or done.')}</p>}
    </div>
  )
}
