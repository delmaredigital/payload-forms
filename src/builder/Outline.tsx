import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type Announcements, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { Evaluation, FormDefinition } from '../core/index.js'
import { useEditor } from './editor.js'
import { iconFor, nameOf, plain } from './meta.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Icon } from './ui.js'

/*
 * Pages and questions form one flat list for dragging, so a question can cross
 * into another page. Its place is worked out from the page heading above it.
 */
type Entry = { key: string; page: string; question?: string }
const entriesOf = (definition: FormDefinition): Entry[] =>
  definition.pages.flatMap((page) => [{ key: `page:${page.id}`, page: page.id }, ...page.questions.map(({ id }) => ({ key: id, page: page.id, question: id }))])

function moveTo(definition: FormDefinition, active: string, over: string): ops.Moved | undefined {
  const entries = entriesOf(definition)
  const from = entries.findIndex(({ key }) => key === active)
  const to = entries.findIndex(({ key }) => key === over)
  if (from < 0 || to < 0 || from === to) return
  const rest = entries.filter((_, index) => index !== from)
  // Above the first page there is nothing, so that counts as its first place.
  const above = rest.slice(0, Math.max(to, 1))
  const heading = above.findLastIndex(({ question }) => !question)
  return ops.moveQuestion(definition, active, above[heading]!.page, above.length - heading - 1)
}

function Item({ id, onPick, selected, name, mark, quiet, hidden, icon, page, grip, blocked }: {
  id: string; onPick: () => void; selected: boolean; name: string; mark?: string; quiet?: boolean; hidden?: boolean; icon?: ReactNode; page?: boolean; grip?: boolean; blocked?: boolean
}) {
  const t = useT()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: { draggable: !grip } })
  const style: CSSProperties = { transform: transform ? `translate3d(0,${Math.round(transform.y)}px,0)` : undefined, transition }
  return (
    <li ref={setNodeRef} style={style} className={`pfb-item${page ? ' pfb-item--page' : ''}`} data-on={selected} data-hidden={hidden} data-dragging={isDragging} data-blocked={blocked}>
      {grip && <button type="button" ref={setActivatorNodeRef} className="pfb-grip" {...attributes} {...listeners} aria-label={t('Move “{name}”', { name })}><Icon name="grip" /></button>}
      <button type="button" className="pfb-item__pick" aria-current={selected || undefined} onClick={onPick}>
        {icon}<span className="pfb-item__name">{name}</span>
        {mark && <span className={`pfb-item__mark${quiet ? ' pfb-item__mark--quiet' : ''}`}>{mark}</span>}
      </button>
    </li>
  )
}

/** The pages and questions of the form, to pick from and to put in order. `seen` marks what a tester can't see. */
export function Outline({ seen, onPick }: { seen?: Evaluation; onPick?: (pageId: string) => void }) {
  const t = useT()
  const { definition, words, selected, select, edit, move } = useEditor()
  const [target, setTarget] = useState<{ active: string; over: string }>()
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const entries = useMemo(() => entriesOf(definition), [definition])
  const building = !seen
  const nameFor = (key: unknown) => {
    const id = String(key)
    const place = ops.findQuestion(definition, id)
    return place ? nameOf(place.question, words) : plain(ops.findPage(definition, id.replace(/^page:/, ''))?.title, words.locale, words.fallback) || t('Untitled page')
  }
  const wouldBreak = (active: string, over: string) => {
    const moved = moveTo(definition, active, over)
    return moved && 'blocked' in moved
  }
  const blocked = target ? wouldBreak(target.active, target.over) : false
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setTarget(undefined)
    if (over) move(moveTo(definition, String(active.id), String(over.id)))
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => t('Picked up “{name}”.', { name: nameFor(active.id) }),
    onDragOver: ({ active, over }) => (over && active.id !== over.id ? [t('“{name}” is at “{other}”.', { name: nameFor(active.id), other: nameFor(over.id) }), ...(wouldBreak(String(active.id), String(over.id)) ? [t('It can’t go here, because a rule depends on the order.')] : [])].join(' ') : undefined),
    onDragEnd: ({ active, over }) => (over ? t('Dropped “{name}”.', { name: nameFor(active.id) }) : t('“{name}” stays where it was.', { name: nameFor(active.id) })),
    onDragCancel: ({ active }) => t('“{name}” stays where it was.', { name: nameFor(active.id) }),
  }
  const screen = (key: 'welcome' | 'confirmation', name: string) => (
    <div className="pfb-item pfb-item--page" data-on={building && selected === key}>
      <button type="button" className="pfb-item__pick" aria-current={(building && selected === key) || undefined} onClick={() => select(key)}><Icon name={key === 'welcome' ? 'door' : 'check'} /><span className="pfb-item__name">{name}</span></button>
    </div>
  )

  return (
    <nav aria-label={t('Form outline')}>
      {building && (definition.welcome ? <div className="pfb-page">{screen('welcome', t('Welcome page'))}</div> : (
        <button type="button" className="pfb-add pfb-page" onClick={() => { edit((form) => ({ ...form, welcome: { title: t('Welcome'), button: t('Start') } })); select('welcome') }}>{t('Add a welcome page')}</button>
      ))}
      <DndContext
        id={useId()}
        sensors={sensors} collisionDetection={closestCenter} accessibility={{ announcements, screenReaderInstructions: { draggable: t('Press Space to pick up a question, the arrow keys to move it and Space again to drop it. Press Escape to cancel.') } }}
        onDragOver={({ active, over }) => setTarget(over ? { active: String(active.id), over: String(over.id) } : undefined)} onDragEnd={onDragEnd} onDragCancel={() => setTarget(undefined)}
      >
        <SortableContext items={entries.map(({ key }) => key)} strategy={verticalListSortingStrategy}>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {entries.map(({ key, page: pageId, question: questionId }) => {
              const page = ops.findPage(definition, pageId)!
              const question = questionId ? page.questions.find(({ id }) => id === questionId)! : undefined
              const id = questionId ?? pageId
              const hidden = seen && !(questionId ? seen.questions : seen.pages).has(id)
              return (
                <Item
                  key={key} id={key} page={!question} name={nameFor(key)} selected={building && selected === id} hidden={hidden} grip={building && Boolean(question)}
                  icon={question && <Icon name={iconFor(question.type)} />} blocked={blocked && target?.active === key}
                  mark={hidden ? t('Hidden') : building && (question ?? page).showWhen ? t('Rule') : undefined} quiet={hidden}
                  onPick={() => (building ? select(id) : onPick?.(pageId))}
                />
              )
            })}
          </ul>
        </SortableContext>
      </DndContext>
      {building && (
        <>
          <button type="button" className="pfb-add" style={{ marginTop: 8 }} onClick={() => { const added = ops.addPage(definition, t('Page {number}', { number: definition.pages.length + 1 })); edit(() => added.definition); select(added.id) }}>{t('Add a page')}</button>
          <div style={{ marginTop: 12 }}>{screen('confirmation', t('Thank-you page'))}</div>
        </>
      )}
    </nav>
  )
}
