import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { extensionData, isSafeUrl, LIMITS, MAX_FILES, videoSource, type Choice, type Confirmation, type FileKind, type FormImage, type Question } from '../core/index.js'
import { PanelBoundary } from '../extend/context.js'
import { useEditor } from './editor.js'
import { infoFor, startChoices, typeInfo } from './meta.js'
import * as ops from './ops.js'
import { ImagePicker } from './ImagePicker.js'
import { CalculationPanel } from './Calculation.js'
import { LinkSettings } from './Links.js'
import { RuleEditor } from './RuleEditor.js'
import { Check, IconButton, NumberRow, Row, SelectRow, TextRow } from './ui.js'

function Choices({ question }: { question: Question }) {
  const { types, edit, read, write } = useEditor()
  const choices = (question.settings?.choices ?? []) as Choice[]
  const [wantsPlaces, setWantsPlaces] = useState(false)
  const limited = wantsPlaces || choices.some(({ places }) => places)
  const list = useRef<HTMLDivElement>(null)
  const focus = useRef<string | undefined>(undefined)
  // By id, because this can also run before the new choice is on the screen.
  useLayoutEffect(() => {
    const input = focus.current && list.current!.querySelector<HTMLElement>(`[data-choice="${CSS.escape(focus.current)}"]`)
    if (!input) return
    input.focus()
    focus.current = undefined
  })
  const set = (next: Choice[], tag?: string) => edit((form) => ops.setChoices(form, question.id, next, types), tag)
  const fresh = (label = ''): Choice => ({ id: ops.newId('c'), label })
  const insert = (index: number) => {
    const choice = fresh()
    focus.current = choice.id
    set(choices.toSpliced(index, 0, choice))
  }
  const drop = (index: number) => {
    focus.current = (choices[index - 1] ?? choices[index + 1])?.id
    set(choices.toSpliced(index, 1))
  }
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const { key, altKey } = event
    if (key === 'Enter') insert(index + 1)
    else if (key === 'Backspace' && !(event.target as HTMLTextAreaElement).value && choices.length > 1) drop(index)
    else if (altKey && (key === 'ArrowUp' || key === 'ArrowDown')) swap(index, key === 'ArrowUp' ? -1 : 1)
    else return
    event.preventDefault()
  }
  const swap = (index: number, by: -1 | 1) => {
    const to = index + by
    if (to < 0 || to >= choices.length) return
    focus.current = choices[index]!.id
    set(choices.toSpliced(index, 1).toSpliced(to, 0, choices[index]!))
  }
  /** A pasted list becomes one choice per line. */
  const onPaste = (event: ClipboardEvent, index: number) => {
    const lines = event.clipboardData.getData('text').split(/\r?\n/).map((line) => line.replace(/^\s*[-*•]\s+/, '').trim()).filter(Boolean)
    if (lines.length < 2) return
    event.preventDefault()
    const current = read(choices[index]!.label).value
    const [first, ...rest] = current ? [current, ...lines] : lines
    set([...choices.slice(0, index), { ...choices[index]!, label: write(choices[index]!.label, first!) }, ...rest.map(fresh), ...choices.slice(index + 1)])
  }
  return (
    <div role="group" aria-label="Choices">
      <div className="pfb-label" aria-hidden="true">Choices</div>
      <div className="pfb-choices" ref={list}>
        {choices.map((choice, index) => {
          const { value, hint } = read(choice.label)
          return (
            <div key={choice.id} className="pfb-choice">
              <textarea
                data-choice={choice.id} className="pfb-input" rows={1} aria-label={`Choice ${index + 1}`} value={value} placeholder={hint || `Choice ${index + 1}`} aria-invalid={!value.trim() && !hint ? true : undefined}
                onKeyDown={(event) => onKeyDown(event, index)} onPaste={(event) => onPaste(event, index)}
                onChange={(event) => set(choices.with(index, { ...choice, label: write(choice.label, event.target.value) }), `choice:${choice.id}`)}
              />
              {limited && (
                <input
                  className="pfb-input pfb-choice__places" type="number" min={1} max={LIMITS.places} placeholder="No limit" aria-label={`Places for choice ${index + 1}`} value={choice.places?.max ?? ''}
                  onChange={({ target }) => {
                    const max = target.value === '' ? undefined : target.valueAsNumber
                    if (max === undefined || (Number.isInteger(max) && max >= 1 && max <= LIMITS.places)) set(choices.with(index, ops.patch(choice, { places: max === undefined ? undefined : { max } })), `places:${choice.id}`)
                  }}
                />
              )}
              <IconButton icon="up" label={`Move choice ${index + 1} up`} disabled={index === 0} onClick={() => swap(index, -1)} />
              <IconButton icon="close" label={`Remove choice ${index + 1}`} disabled={choices.length < 2} onClick={() => drop(index)} />
            </div>
          )
        })}
      </div>
      <button type="button" className="pfb-link" onClick={() => insert(choices.length)}>Add a choice</button>
      {!question.restricted && <Check
        label="Choices can be full" checked={limited} hint={limited ? 'Say how many places each one has. More about this is under Settings.' : undefined}
        onChange={(on) => { setWantsPlaces(on); if (!on) set(choices.map((choice) => ops.patch(choice, { places: undefined }))) }}
      />}
    </div>
  )
}

function DateRow({ label, value, onChange }: { label: string; value: string | undefined; onChange: (value: string | undefined) => void }) {
  return <Row label={label}>{(id) => <input id={id} className="pfb-input" type="date" value={value ?? ''} onChange={(event) => onChange(event.target.value || undefined)} />}</Row>
}

const FILE_CHOICES: readonly (readonly [FileKind, string])[] = [['image', 'Pictures'], ['pdf', 'PDF'], ['document', 'Text documents'], ['spreadsheet', 'Spreadsheets']]
const PURPOSES = [
  { value: '', label: 'Nothing in particular' }, { value: 'name', label: 'Their full name' }, { value: 'given-name', label: 'Their first name' }, { value: 'family-name', label: 'Their last name' },
  { value: 'organization', label: 'Where they work' }, { value: 'organization-title', label: 'Their job title' },
]

function TypeSettings({ question }: { question: Question }) {
  const { edit, read, write, typeOptions } = useEditor()
  const settings = (question.settings ?? {}) as Record<string, any>
  const set = (changes: Record<string, unknown>) => edit((form) => ops.updateSettings(form, question.id, changes), `settings:${question.id}:${Object.keys(changes)[0]}`)
  const wholeOnly = (key: string) => (value: number | undefined) => { if (value === undefined || Number.isInteger(value)) set({ [key]: value }) }
  const text = (label: string, key: string) => {
    const { value, hint } = read(settings[key])
    return <TextRow label={label} value={value} placeholder={hint || 'Optional'} onChange={(next) => { const all = write(settings[key], next); set({ [key]: all || undefined }) }} />
  }
  const Own = typeOptions[question.type]?.Settings
  if (Own) return <PanelBoundary label={infoFor(question.type, typeOptions).label}><Own settings={settings} onChange={set} /></PanelBoundary>
  switch (question.type) {
    case 'shortText': case 'longText':
      return (
        <>
          {question.type === 'shortText' && <SelectRow label="It asks for" value={settings.purpose ?? ''} options={PURPOSES} onChange={(value) => set({ purpose: value || undefined })} hint="Lets browsers fill it in for the visitor." />}
          <div className="pfb-pair">
            <NumberRow label="At least (characters)" value={settings.minLength} min={1} placeholder="No limit" onChange={wholeOnly('minLength')} />
            <NumberRow label="At most (characters)" value={settings.maxLength} min={1} placeholder="No limit" onChange={wholeOnly('maxLength')} />
          </div>
        </>
      )
    case 'number':
      return (
        <>
          <div className="pfb-pair">
            <NumberRow label="Lowest" value={settings.min} step="any" placeholder="No limit" onChange={(min) => set({ min })} />
            <NumberRow label="Highest" value={settings.max} step="any" placeholder="No limit" onChange={(max) => set({ max })} />
          </div>
          <Check label="Whole numbers only" checked={settings.integer === true} onChange={(on) => set({ integer: on || undefined })} />
        </>
      )
    case 'date':
      return <div className="pfb-pair"><DateRow label="From" value={settings.min} onChange={(min) => set({ min })} /><DateRow label="Until" value={settings.max} onChange={(max) => set({ max })} /></div>
    case 'calculation': return <CalculationPanel question={question} />
    case 'radio': case 'dropdown': return <Choices question={question} />
    case 'checkboxes':
      return (
        <>
          <Choices question={question} />
          <div className="pfb-pair">
            <NumberRow label="Pick at least" value={settings.min} min={1} placeholder="No limit" onChange={wholeOnly('min')} />
            <NumberRow label="Pick at most" value={settings.max} min={1} placeholder="No limit" onChange={wholeOnly('max')} />
          </div>
        </>
      )
    case 'rating':
      return (
        <>
          <div className="pfb-pair">
            <SelectRow label="Scale" value={String(settings.max ?? 5)} options={[3, 4, 5, 6, 7, 8, 9, 10].map((max) => ({ value: String(max), label: `1 to ${max}` }))} onChange={(value) => set({ max: Number(value) })} />
            <SelectRow label="Shown as" value={settings.look ?? 'stars'} options={[{ value: 'stars', label: 'Stars' }, { value: 'numbers', label: 'Numbers' }]} onChange={(look) => set({ look })} />
          </div>
          <div className="pfb-pair">{text('Lowest means', 'lowLabel')}{text('Highest means', 'highLabel')}</div>
        </>
      )
    case 'file': {
      const kinds = settings.kinds as FileKind[] | undefined
      const toggle = (kind: FileKind, on: boolean) => {
        const next = FILE_CHOICES.map(([name]) => name).filter((name) => (name === kind ? on : !kinds || kinds.includes(name)))
        if (next.length) set({ kinds: next.length === FILE_CHOICES.length ? undefined : next })
      }
      return (
        <>
          <NumberRow label="How many files at most" value={settings.maxFiles ?? 1} min={1} onChange={(value) => { if (value !== undefined && Number.isInteger(value) && value <= MAX_FILES) set({ maxFiles: value === 1 ? undefined : value }) }} />
          <fieldset className="pfb-kinds"><legend>What visitors can send</legend>{FILE_CHOICES.map(([kind, label]) => <Check key={kind} label={label} checked={!kinds || kinds.includes(kind)} onChange={(on) => toggle(kind, on)} />)}</fieldset>
        </>
      )
    }
    case 'statement':
      return (
        <div className="pfb-pair">
          <SelectRow label="Size" value={settings.size ?? 'medium'} options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} onChange={(size) => set({ size })} />
          <SelectRow label="Position" value={settings.align ?? 'start'} options={[{ value: 'start', label: 'Left' }, { value: 'center', label: 'Center' }]} onChange={(align) => set({ align })} />
        </div>
      )
    case 'image': return <ImagePicker label="Picture" image={settings.image as FormImage | undefined} onChange={(image) => set({ image })} />
    case 'video':
      return <TextRow label="Address of the video" value={settings.url ?? ''} placeholder="https://www.youtube.com/watch?v=…" onChange={(url) => set({ url: url.trim() || undefined })} hint="From YouTube or Vimeo, or a file that ends in .mp4 or .webm." error={settings.url && !videoSource(settings.url) ? 'This doesn’t look like a video we can show.' : undefined} />
    default: return null
  }
}

const LABELS: Record<string, string> = { statement: 'Heading', image: 'Describe the picture', video: 'Describe the video', checkbox: 'Text beside the box' }
const HELP: Record<string, string> = { statement: 'Text', image: 'Caption', video: 'Caption' }

function QuestionPanel({ place }: { place: ops.Place }) {
  const { definition, types, typeOptions, edit, select, move, read, write, canRestrict } = useEditor()
  const { question } = place
  const { id } = question
  const kind = types.get(question.type)?.kind
  const computed = Boolean(types.get(question.type)?.compute)
  const set = (changes: Partial<Question>, tag?: string) => edit((form) => ops.updateQuestion(form, id, changes), tag && `${tag}:${id}`)
  const label = read(question.label)
  const help = read(question.help)
  const labelInput = useRef<HTMLTextAreaElement>(null)
  const isNew = /^New |^Describe this /.test(label.value)
  // A question that was just added is waiting for its text.
  useEffect(() => { if (isNew) labelInput.current?.select() }, [id])
  const remove = () => {
    const all = ops.listQuestions(definition)
    const at = all.findIndex((other) => other.question.id === id)
    const next = all[at + 1]?.page === place.page ? all[at + 1] : all[at - 1]?.page === place.page ? all[at - 1] : undefined
    edit((form) => ops.removeQuestion(form, id, types))
    select(next?.question.id ?? place.page.id)
  }
  const duplicate = () => { const copy = ops.duplicateQuestion(definition, id); edit(() => copy.definition); select(copy.id) }
  const known = typeInfo.some(({ name }) => name === question.type)
  return (
    <div className="pfb-stack">
      <div className="pfb-panel__head">
        <h2>{infoFor(question.type, typeOptions).label}</h2>
        <div className="pfb-panel__actions">
          <IconButton icon="up" label="Move up" onClick={() => move(ops.stepQuestion(definition, id, -1))} />
          <IconButton icon="down" label="Move down" onClick={() => move(ops.stepQuestion(definition, id, 1))} />
          <IconButton icon="copy" label="Duplicate" onClick={duplicate} />
          <IconButton icon="bin" label="Remove" onClick={remove} />
        </div>
      </div>
      <TextRow label={LABELS[question.type] ?? 'Question'} lines={2} inputRef={labelInput as never} value={label.value} placeholder={label.hint} error={!label.value.trim() && !label.hint ? 'This can’t be empty.' : undefined} onChange={(value) => set({ label: write(question.label, value) }, 'label')} />
      <TextRow label={HELP[question.type] ?? 'Help text'} lines={question.type === 'statement' ? 4 : 1} value={help.value} placeholder={help.hint || 'Optional'} onChange={(value) => set({ help: write(question.help, value) || undefined }, 'help')} hint={question.type === 'statement' ? 'Use **bold**, *italic* and [a link](https://example.com).' : undefined} />
      {kind !== 'none' && !computed && !question.hidden && <Check label="Visitors must answer this" checked={question.required === true} onChange={(on) => set({ required: on || undefined })} />}
      <TypeSettings question={question} />
      <Check label="Half the width" checked={question.width === 'half'} onChange={(on) => set({ width: on ? 'half' : undefined })} hint="Two in a row sit side by side where there’s room." />
      {kind !== 'none' && (canRestrict || question.restricted) && <Check label="Only some people may see the answer" checked={question.restricted === true} onChange={(on) => edit((form) => ops.setRestricted(form, id, on, types))} hint="For responses sent after you publish. Emails show ••• in its place. Services the form is connected to still get it." />}
      {computed && <Check label="Hide it from visitors" checked={question.hidden === true} onChange={(on) => set({ hidden: on || undefined })} hint="You see the result with each response. Visitors could still find out how it’s calculated." />}
      <LinkSettings question={question} />
      <QuestionPanels question={question} />
      {known && <SelectRow label="Kind of question" value={question.type} options={[...types.keys()].map((name) => ({ value: name, label: infoFor(name, typeOptions).label }))} onChange={(type) => edit((form) => ops.changeType(form, id, type, types, startChoices, typeOptions[type]?.settings))} />}
      <hr />
      <RuleEditor id={id} rule={question.showWhen} what="question" />
    </div>
  )
}

/** What extensions add to the settings of a question. */
function QuestionPanels({ question }: { question: Question }) {
  const { extensions, definition, edit, readOnly, words } = useEditor()
  return extensions.map(({ name, label, panels }) => panels?.question && (
    <PanelBoundary key={name} label={label}>
      <panels.question
        question={question} value={extensionData(question.extensions, name)} definition={definition} locale={words.locale} readOnly={readOnly}
        onChange={(value) => edit((form) => ops.setExtension(form, question.id, name, value), `extension:${name}:${question.id}`)}
      />
    </PanelBoundary>
  ))
}

function PagePanel({ id }: { id: string }) {
  const { definition, types, edit, select, move, read, write } = useEditor()
  const page = ops.findPage(definition, id)!
  const index = definition.pages.indexOf(page)
  const title = read(page.title)
  const description = read(page.description)
  const duplicate = () => { const copy = ops.duplicatePage(definition, id); edit(() => copy.definition); select(copy.id) }
  return (
    <div className="pfb-stack">
      <div className="pfb-panel__head">
        <h2>Page {index + 1}</h2>
        <div className="pfb-panel__actions">
          <IconButton icon="up" label="Move up" disabled={index === 0} onClick={() => move(ops.movePage(definition, id, index - 1))} />
          <IconButton icon="down" label="Move down" disabled={index === definition.pages.length - 1} onClick={() => move(ops.movePage(definition, id, index + 1))} />
          <IconButton icon="copy" label="Duplicate" onClick={duplicate} />
          <IconButton icon="bin" label="Remove" disabled={definition.pages.length < 2} onClick={() => { edit((form) => ops.removePage(form, id, types)); select(definition.pages[index === 0 ? 1 : index - 1]!.id) }} />
        </div>
      </div>
      <TextRow label="Title" value={title.value} placeholder={title.hint || 'Optional'} onChange={(value) => edit((form) => ops.updatePage(form, id, { title: write(page.title, value) || undefined }), `title:${id}`)} />
      <TextRow label="Text under the title" lines={3} value={description.value} placeholder={description.hint || 'Optional'} onChange={(value) => edit((form) => ops.updatePage(form, id, { description: write(page.description, value) || undefined }), `description:${id}`)} />
      {index === definition.pages.length - 1 && <SendButton />}
      <hr />
      <RuleEditor id={id} rule={page.showWhen} what="page" />
    </div>
  )
}

function SendButton() {
  const { definition, context, edit, read, write } = useEditor()
  const { value, hint } = read(definition.submitLabel)
  return <TextRow label="Text on the last button" value={value} placeholder={hint || context.texts('submit')} onChange={(next) => edit((form) => ops.patch(form, { submitLabel: write(form.submitLabel, next) || undefined }), 'submitLabel')} />
}

function ScreenPanel({ which }: { which: 'welcome' | 'confirmation' }) {
  const { definition, context, edit, select, read, write } = useEditor()
  const screen: Confirmation = definition[which] ?? {}
  const { url } = screen
  const set = (key: 'title' | 'message' | 'button' | 'url') => (value: string) => edit((form) => {
    const next = key === 'url' ? value.trim() || undefined : write(form[which]?.[key], value) || undefined
    return ops.patch(form, { [which]: ops.patch(form[which] ?? {}, { [key]: next }) })
  }, `${which}:${key}`)
  const field = (key: 'title' | 'message' | 'button') => read(screen[key])
  const done = which === 'confirmation'
  return (
    <div className="pfb-stack">
      <div className="pfb-panel__head">
        <h2>{done ? 'Thank-you page' : 'Welcome page'}</h2>
        {!done && <IconButton icon="bin" label="Remove" onClick={() => { edit((form) => ops.patch(form, { welcome: undefined })); select(definition.pages[0]!.id) }} />}
      </div>
      <TextRow label="Title" value={field('title').value} placeholder={field('title').hint || (done ? context.texts('thanksTitle') : 'Optional')} onChange={set('title')} />
      <TextRow label="Text" lines={4} value={field('message').value} placeholder={field('message').hint || (done && !screen.title ? context.texts('thanksMessage') : 'Optional')} onChange={set('message')} hint="Leave an empty line between paragraphs." />
      <TextRow label="Text on the button" value={field('button').value} placeholder={field('button').hint || (done ? 'No button' : context.texts('start'))} onChange={set('button')} />
      {done && (screen.button || url) && <TextRow label="Where the button goes" value={url ?? ''} placeholder="https://example.com or /events" onChange={set('url')} error={url && !isSafeUrl(url) ? 'Start with https:// or /.' : undefined} />}
      <p className="pfb-hint">Pictures and layout are under Design.</p>
    </div>
  )
}

/** The settings of whatever is selected. */
export function Inspector() {
  const { definition, selected } = useEditor()
  if (selected === 'welcome' || selected === 'confirmation') return <ScreenPanel key={selected} which={selected} />
  const place = ops.findQuestion(definition, selected)
  return place ? <QuestionPanel key={selected} place={place} /> : <PagePanel key={selected} id={ops.findPage(definition, selected)?.id ?? definition.pages[0]!.id} />
}
