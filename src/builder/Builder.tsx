import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canBeFull, checkExtensions, checksOf, createQuestionTypes, evaluateForm, extensionData, sourcedQuestions, validateDefinition, validateFollowUps, type ActionInfo, type AnswerCheck, type Answers, type Evaluation, type FormDefinition, type FormImage, type Given, type QuestionType } from '../core/index.js'
import { NEEDS_COPY } from '../core/places.js'
import { PanelBoundary } from '../extend/context.js'
import type { AdminExtension, OutlinePanelProps } from '../extend/types.js'
import { Boundary } from '../react/Boundary.js'
import type { FieldProps, FormContext } from '../react/fields.js'
import { fontStacks } from '../react/look.js'
import { PayloadForm, type SendResult } from '../react/PayloadForm.js'
import { createTexts } from '../react/texts.js'
import { themes as builtInThemes, type Theme } from '../templates/index.js'
import { Canvas } from './Canvas.js'
import { DesignPanel, DesignStage, Device, devices, Themes } from './Design.js'
import { EditorContext, type Editor, type Offered, type Selection, type TypeOptions } from './editor.js'
import { FollowUps } from './FollowUps.js'
import { Inspector } from './Inspector.js'
import { LinkMaker } from './Links.js'
import { plain } from './meta.js'
import * as ops from './ops.js'
import { Outline } from './Outline.js'
import { PaymentSettings, type PaymentConnection } from './Payment.js'
import { PlacesSettings } from './Places.js'
import { builderStyles } from './styles.js'
import { Stages } from './Stages.js'
import { TestPanel } from './TestPanel.js'
import { mark, TranslateContext, useT } from './translate.js'
import { Check, Confirm, IconButton, Menu, NumberRow, Row, Segments, Select, Waiting, isNarrow } from './ui.js'
import { useAutosave, useDraft, type Draft } from './useDraft.js'

const FONT_LABELS: Record<string, string> = {
  inherit: mark('Your site'), sans: mark('Sans serif'), humanist: mark('Humanist'), geometric: mark('Geometric'), serif: mark('Serif'), oldStyle: mark('Old style'), slab: mark('Slab'), condensed: mark('Condensed'), rounded: mark('Rounded'), mono: mark('Monospace'),
}

/** Problems with these are solved there. */
const IN_SETTINGS = new Set(['followUps', 'places', 'payment'])
const noOptions = {}
const noSources: readonly { name: string; label: string }[] = []
const FAILED = mark('The choices couldn’t be looked up. Try again later.')
const REMOVED = mark('This site no longer offers this collection. Choose another one, or type a list.')
const noExtensions: readonly AdminExtension[] = []

/** What a site can add to the builder. Give the visitor's form the same types, components and fonts. */
export interface BuilderExtensions {
  questionTypes?: readonly QuestionType[]
  components?: FormContext['components'] & Record<string, React.ComponentType<FieldProps>>
  /** What answers have to be like for some of your actions, for the test of the form. */
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  /** Names, starting settings and settings panels for your question types, by type name. */
  typeOptions?: Record<string, TypeOptions>
  /** `{ brand: { label: 'Our font', stack: '"Inter", sans-serif' } }` */
  fonts?: Record<string, { label: string; stack: string }>
  /** Shown before the built-in themes. */
  themes?: readonly Theme[]
  /** Your own words, as you give them to the visitor's form. */
  messages?: Record<string, string>
}

export type { PaymentConnection } from './Payment.js'
export type SaveResult = { ok: true } | { ok: false; conflict?: boolean; message?: string }

export interface BuilderProps extends BuilderExtensions {
  initial: Draft
  /** Whether visitors can see a version of this form, and whether there are changes they can't see yet. */
  published: boolean
  changed: boolean
  save: (draft: Draft) => Promise<SaveResult>
  publish: (draft: Draft) => Promise<SaveResult>
  unpublish?: () => Promise<SaveResult>
  onDuplicate?: () => void
  onDelete?: () => void
  /** Where the published form can be seen. */
  liveURL?: string
  readOnly?: boolean
  locales?: { code: string; label: string }[]
  defaultLocale?: string
  /** Where Payload runs, when the admin is on another origin. */
  origin?: string
  openLibrary?: (onPick: (image: FormImage) => void) => void
  art?: readonly { name: string; url: string }[]
  onTitle?: (title: string) => void
  /** What the site offers besides email. */
  actions?: readonly ActionInfo[]
  extensions?: readonly AdminExtension[]
  /** Whether the site has a place for visitors' files. */
  uploads?: boolean
  /** Whether the site says who sees restricted answers, so that editors can restrict questions. */
  canRestrict?: boolean
  /** Checks the answers of a test like the live form would. */
  test?: (draft: Draft, answers: Answers) => Promise<SendResult>
  /** Whether the site can take payments at all. */
  canPay?: boolean
  /** Asks whether this form could take money right now. Undefined when that can't be known. */
  checkPayments?: () => Promise<PaymentConnection | undefined>
  /** The collections of the site that choices can come from. */
  sources?: readonly { name: string; label: string }[]
  /** Asks what they offer this form right now. Undefined when that can't be known. */
  loadChoices?: () => Promise<Record<string, Offered> | undefined>
  /** The person working on the form, as a first address for emails. */
  me?: string
}

/** What only a copy of the form can do. */
const COPY: ReadonlySet<string | undefined> = new Set(Object.values(NEEDS_COPY))

type Mode = 'build' | 'design' | 'test' | 'settings'
const MODES = [{ value: 'build', label: mark('Build') }, { value: 'design', label: mark('Design') }, { value: 'test', label: mark('Test') }, { value: 'settings', label: mark('Settings') }]

export function Builder(props: BuilderProps) {
  const t = useT()
  const { initial, save, publish, unpublish, uploads = false, questionTypes, typeOptions = noOptions, extensions = noExtensions, messages, components, answerChecks, fonts: ownFonts, themes, locales, defaultLocale, origin, art = [] } = props
  const { draft, change, undo, redo, canUndo, canRedo } = useDraft(initial)
  const { definition } = draft
  const [mode, setMode] = useState<Mode>('build')
  const [selected, setSelected] = useState<Selection>(() => initial.definition.pages[0]?.questions[0]?.id ?? initial.definition.pages[0]!.id)
  const panel = useRef<HTMLElement>(null)
  const select = useCallback((id: Selection) => {
    setSelected(id)
    // On a narrow screen the settings are below the outline, and could be out of sight.
    if (isNarrow()) requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }))
  }, [])
  const [locale, setLocale] = useState(defaultLocale)
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState({ published: props.published, changed: props.changed })
  const [publishing, setPublishing] = useState(false)
  const [problems, setProblems] = useState<{ message: string; id?: string; copy?: true }[]>([])
  const [asking, setAsking] = useState<'unpublish' | 'delete'>()
  const [full, setFull] = useState(false)
  const [device, setDevice] = useState('desktop')
  /** Goes up with each test. */
  const [attempt, setAttempt] = useState(0)
  /** What the link says, while testing. */
  const [given, setGiven] = useState<Given>({})
  const [seen, setSeen] = useState<Evaluation>()

  const root = useRef<HTMLDivElement>(null)

  /* Payments */
  const [connection, setConnection] = useState<PaymentConnection>()
  const { checkPayments } = props
  const pays = Boolean(definition.payment)
  useEffect(() => {
    if (!pays || !checkPayments) return
    let gone = false
    void checkPayments().then((found) => { if (!gone) setConnection(found) })
    return () => { gone = true }
  }, [pays, checkPayments])

  /* Choices from a collection */
  const { loadChoices, sources = noSources } = props
  /** Undefined until something was answered, or nothing could be. */
  const [{ found, during }, setFound] = useState<{ found?: Record<string, Offered> | 'failed'; /** The test it was asked for. */ during?: number }>({})
  const from = [...new Set(sourcedQuestions(definition).map(({ settings }) => settings.choicesFrom))].join()
  const offered = useMemo<Record<string, Offered>>(() => (!found ? {} : { ...Object.fromEntries(from.split(',').map((name) => [name, { problem: found === 'failed' ? FAILED : REMOVED }])), ...(found !== 'failed' && found) }), [found, from])
  const filled = useMemo(() => ops.withOffered(definition, offered), [definition, offered])
  const usesSources = from !== ''
  /** A test only starts with what is on offer now, not with what was the last time. */
  const pending = usesSources && loadChoices !== undefined && during !== attempt
  const untested = pending ? undefined : from.split(',').map((name) => offered[name]?.problem).find((problem) => problem !== undefined)
  // Again for each test: what is on offer changes all the time.
  useEffect(() => {
    if (!usesSources || !loadChoices) return
    let gone = false
    void loadChoices().catch(() => undefined).then((next) => { if (!gone) setFound({ found: next ?? 'failed', during: attempt }) })
    return () => { gone = true }
  }, [usesSources, loadChoices, attempt])

  /* Saving */
  const failure = useRef('')
  const autosave = useAutosave(useCallback(async (next: Draft) => {
    const result = await save(next)
    failure.current = result.ok ? '' : result.message ?? ''
    return result.ok ? 'ok' : result.conflict ? 'conflict' : 'failed'
  }, [save]))
  const known = useRef(draft)
  const { schedule } = autosave
  useEffect(() => {
    if (known.current === draft || props.readOnly) return
    known.current = draft
    setStatus((status) => ({ ...status, changed: true }))
    schedule(draft)
  }, [draft, schedule, props.readOnly])
  const { isWaiting, flush } = autosave
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (isWaiting()) event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    // Leaving through a link inside the admin doesn't unload the page, so save what's left.
    return () => { window.removeEventListener('beforeunload', warn); if (isWaiting()) void flush() }
  }, [])
  const { onTitle } = props
  useEffect(() => onTitle?.(draft.title), [draft.title, onTitle])

  /* Editing */
  const types = useMemo(() => ops.typesFor(definition, new Map([...createQuestionTypes(questionTypes)].filter(([name]) => name !== 'file' || uploads))), [definition, questionTypes, uploads])
  const allTypes = useMemo(() => [...types.values()], [types])
  const fonts = useMemo(() => ({ ...ownFonts, ...Object.fromEntries(Object.entries(fontStacks).map(([name, stack]) => [name, { label: t(FONT_LABELS[name] ?? name), stack }])) }), [ownFonts, t])
  const stacks = useMemo(() => Object.fromEntries(Object.entries(fonts).map(([name, { stack }]) => [name, stack])), [fonts])
  const context = useMemo<FormContext>(() => ({ locale, fallbackLocale: defaultLocale, texts: createTexts(messages), messages, origin, types, components }), [locale, defaultLocale, messages, origin, types, components])
  // Newer than `definition` while several changes come before the next render. Each has to start from the one before it.
  const [followUps, typesNow] = [useRef(draft.followUps), useRef(types)]
  followUps.current = draft.followUps
  typesNow.current = types
  const newest = useRef(definition)
  newest.current = definition
  const edit = useCallback<Editor['edit']>((update, tag) => {
    if (props.readOnly) return
    const before = newest.current
    const next = newest.current = update(before)
    if (ops.askAgain(followUps.current, before, next, typesNow.current) !== followUps.current) setNotice(t('What happens after someone sends the form depends on this question. Check it under Settings.'))
    // Together, so that one undo brings both back.
    change((draft) => ({ definition: next, followUps: ops.askAgain(draft.followUps, before, next, typesNow.current) }), tag)
  }, [change, props.readOnly, t])
  const editor = useMemo<Editor>(() => {
    const words = { definition: filled, types, locale, fallback: defaultLocale, t }
    return {
      definition, types, typeOptions, words, context, fonts, selected, select, edit, art, extensions, readOnly: props.readOnly === true, canRestrict: props.canRestrict === true, sources, offered, openLibrary: props.openLibrary, notify: setNotice,
      move: (moved) => {
        if (!moved) return false
        if ('blocked' in moved) {
          const { question, target, targetIsPage } = moved.blocked
          const name = (text: typeof target) => plain(text, locale, defaultLocale) || t('Untitled')
          const names = { question: name(question), other: name(target) }
          setNotice(targetIsPage ? t('“{question}” has to stay before the page “{other}”, which depends on it.', names) : t('“{question}” has to stay before “{other}”, which depends on it.', names))
          return false
        }
        setNotice('')
        edit(() => moved.definition)
        return !props.readOnly
      },
      read: (text) => ops.readText(text, locale, defaultLocale), write: (text, value) => ops.writeText(text, value, locale, defaultLocale),
    }
  }, [definition, filled, sources, offered, types, typeOptions, context, fonts, selected, edit, art, extensions, props.readOnly, props.canRestrict, props.openLibrary, locale, defaultLocale, t])
  // After undo, what was open may be gone.
  const exists = selected === 'confirmation' || (selected === 'welcome' ? Boolean(definition.welcome) : Boolean(ops.findPage(definition, selected) ?? ops.findQuestion(definition, selected)))
  useEffect(() => { if (!exists) select(definition.pages[0]!.id) }, [exists, definition])
  const pageOfSelected = selected === 'welcome' || selected === 'confirmation' ? selected : ops.findQuestion(definition, selected)?.page.id ?? selected

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' || mode === 'test') return
      const at = event.target as HTMLElement
      if (at !== document.body && !root.current?.contains(at)) return
      // Undo inside a field would be the browser's own, which knows nothing about the form.
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, mode])

  const findProblems = (named: boolean): { message: string; id?: string }[] => {
    const issues = [
      ...(!named || draft.title.trim() ? [] : [{ message: t('Give the form a name first. Only your team sees it.') }]),
      ...validateDefinition(definition, types).map(({ message, id }) => ({ message: t.message(message), id })),
    ]
    // A broken form can make a follow-up look broken too, so its own problems come first.
    if (!issues.length) issues.push(...validateFollowUps(draft.followUps, definition, types, props.actions?.filter(({ hidden }) => !hidden)).map(({ message }) => ({ message: t.message(message), id: 'followUps' })))
    if (!issues.length) issues.push(...extensions.flatMap((extension) => {
      const own = t.with(extension.translations)
      return checkExtensions([extension], draft.extensions, definition, types).map(({ message, id = 'followUps' }) => ({ message: own.message(message), id }))
    }))
    return issues
  }
  /** Says what the live form would. When that can't be known, it says so instead of thanking for answers nobody checked. */
  const sendTest = async ({ answers }: { answers: Answers }): Promise<SendResult> => {
    const issues = findProblems(false)
    setProblems(issues)
    if (issues.length) return { ok: false, error: 'unavailable', message: t('These answers can’t be checked yet. Fix what’s listed above first.') }
    if (!props.test) return { ok: true }
    const result = await props.test(draft, answers)
    return !result.ok && result.message ? { ...result, message: t.message(result.message) } : result
  }
  const onPublish = async () => {
    const issues = findProblems(true)
    setProblems(issues)
    if (issues.length) return
    setPublishing(true)
    setNotice('')
    try {
      // Asked again, because the site's settings can have changed. The server refuses it too, but can't say where to look.
      const money = pays ? await checkPayments?.() : undefined
      if (money) setConnection(money)
      if (money?.ready === false) return setProblems([{ message: t.message(money.message), id: 'payment' }])
      // Exactly what was checked above, also when someone goes on typing.
      const result = await autosave.exclusive(async () => {
        const result = await publish(draft)
        // Newer changes may have been saved before, but what was just published replaced them.
        if (result.ok && known.current !== draft) schedule(known.current)
        return result
      })
      if (!result) return
      if (result.ok) {
        setStatus({ published: true, changed: known.current !== draft })
        setNotice(`${status.published ? t('Your changes are live.') : t('Your form is live.')}${money?.test ? ` ${t('Its payments are only a test: no real money moves.')}` : ''}`)
      } else setProblems([{ message: result.message ? t.message(result.message) : t('The form couldn’t be published. Try again.'), ...(COPY.has(result.message) && { copy: true as const }) }])
    } finally { setPublishing(false) }
  }
  const nameOfProblem = (id?: string) => {
    if (id && IN_SETTINGS.has(id)) return t('Settings')
    if (id === 'welcome' || id === 'confirmation') return id === 'welcome' ? t('Welcome page') : t('Thank-you page')
    const place = id ? ops.findQuestion(definition, id) : undefined
    const page = id ? ops.findPage(definition, id) : undefined
    return place ? plain(place.question.label, locale, defaultLocale) || t('Question {number} on page {page}', { number: place.index + 1, page: place.pageIndex + 1 }) : page ? t('Page {number}', { number: definition.pages.indexOf(page) + 1 }) : ''
  }

  const saveTexts: Record<typeof autosave.state, string> = { saved: t('Saved'), waiting: t('Saving…'), saving: t('Saving…'), failed: t('Not saved.'), conflict: '' }
  const start = (name: Mode) => {
    if (name === 'test') { setSeen(evaluateForm(filled, {}, types)); setAttempt((count) => count + 1) }
    setMode(name)
  }
  const { published, changed } = status
  const around: Omit<OutlinePanelProps, 'children'> = {
    definition, locale, readOnly: props.readOnly === true, selected, select,
    move: (id, to) => {
      const now = newest.current
      return editor.move(typeof to === 'number' ? ops.stepQuestion(now, id, to) : ops.findQuestion(now, id) && ops.findPage(now, to.page) && ops.moveQuestion(now, id, to.page, to.index))
    },
  }
  // The first extension is closest to the list. If one breaks, what is inside it is still there.
  const outline = extensions.reduce<React.ReactNode>((children, { name, label, panels, translations }) => (panels?.outline
    ? <Boundary key={name} fallback={<><p role="alert" className="pfb-problem">{t('“{name}” stopped working here.', { name: label })}</p>{children}</>}><TranslateContext value={t.with(translations)}><panels.outline {...around}><TranslateContext value={t}>{children}</TranslateContext></panels.outline></TranslateContext></Boundary>
    : children), <Outline />)

  return (
    <EditorContext value={editor}>
      <style href="payload-forms-builder" precedence="medium">{builderStyles}</style>
      <div ref={root} className={`pfb${full ? ' pfb--full' : ''}`}>
        <div className="pfb-bar">
          <input className="pfb-bar__title" aria-label={t('Name of the form')} title={t('Only your team sees this name')} placeholder={t('Name this form')} value={draft.title} readOnly={props.readOnly} onChange={(event) => change({ title: event.target.value }, 'title')} />
          {pays && connection?.ready && connection.test && <span className="pfb-testing" title={t('No real money moves.')}>{t('Test payments')}</span>}
          <span role="status" className={`pfb-status${autosave.state === 'failed' ? ' pfb-status--bad' : ''}`}>
            {props.readOnly ? t('You can look, but not change this form.') : saveTexts[autosave.state]}
            {autosave.state === 'failed' && <> {t.message(failure.current)} <button type="button" className="pfb-link" onClick={() => void flush()}>{t('Try again')}</button></>}
          </span>
          {locales && locales.length > 1 && <div style={{ width: 130 }}><Select aria-label={t('Language you’re editing')} value={locale ?? ''} options={locales.map(({ code, label }) => ({ value: code, label }))} onChange={setLocale} /></div>}
          <div className="pfb-bar__pair">
            <IconButton className="pfb-iconbutton--line" icon="undo" label={t('Undo')} disabled={!canUndo} onClick={undo} />
            <IconButton className="pfb-iconbutton--line" icon="redo" label={t('Redo')} disabled={!canRedo} onClick={redo} />
          </div>
          <Segments label={t('Mode')} value={mode} options={MODES.map(({ value, label }) => ({ value, label: t(label) }))} onChange={(value) => start(value as Mode)} />
          <IconButton className="pfb-iconbutton--line" icon={full ? 'shrink' : 'expand'} label={full ? t('Leave full screen') : t('Full screen')} onClick={() => setFull(!full)} />
          <Menu
            label={t('More')} icon="more" items={[
              ...(props.liveURL && published ? [{ label: t('Open the live form'), onClick: () => window.open(props.liveURL, '_blank', 'noopener') }] : []),
              ...(props.onDuplicate ? [{ label: t('Duplicate this form'), onClick: props.onDuplicate }] : []),
              ...(unpublish && published ? [{ label: t('Take it offline'), onClick: () => setAsking('unpublish') }] : []),
              ...(props.onDelete ? [{ label: t('Delete this form'), danger: true, onClick: () => setAsking('delete') }] : []),
            ]}
          />
          {!props.readOnly && <button type="button" className="pfb-button pfb-button--main" disabled={publishing || (published && !changed)} onClick={() => void onPublish()}>{publishing ? t('Publishing…') : !published ? t('Publish') : changed ? t('Publish changes') : t('Published')}</button>}
        </div>
        {autosave.state === 'conflict' && (
          <div role="alert" className="pfb-note pfb-note--bad"><span>{t('Someone else changed this form, so your last changes weren’t saved. Reload to see theirs.')}</span><button type="button" className="pfb-link" onClick={() => location.reload()}>{t('Reload')}</button></div>
        )}
        {notice && <div role="status" className="pfb-note"><span>{notice}</span><button type="button" className="pfb-link" onClick={() => setNotice('')}>{t('Dismiss')}</button></div>}
        {problems.length > 0 && (
          <div role="alert"><ul className="pfb-problems" aria-label={t('Fix these before publishing')}>
            {problems.map(({ message, id, copy }, index) => {
              const name = nameOfProblem(id)
              return <li key={index}><span>{message}</span>{id && name && <button type="button" className="pfb-link" onClick={() => { if (IN_SETTINGS.has(id)) setMode('settings'); else { select(id); setMode('build') } }}>{name}</button>}{copy && props.onDuplicate && <button type="button" className="pfb-link" onClick={props.onDuplicate}>{t('Duplicate this form')}</button>}</li>
            })}
          </ul></div>
        )}

        {mode === 'settings' ? (
          <div className="pfb-stage" style={{ flex: 1, overflowY: 'auto', background: 'var(--bg)', padding: 0 }}>
            <div className="pfb-settings">
              <section>
                <h2>{t('Taking responses')}</h2>
                <div className="pfb-stack">
                  <Check label={t('This form takes responses')} checked={draft.acceptingResponses} onChange={(acceptingResponses) => change({ acceptingResponses })} hint={t('Turn it off and publish to close the form. Visitors see that it’s closed.')} />
                  <Row label={t('Close it by itself on')} hint={t('In your own time zone. Leave it empty to keep the form open.')}>
                    {(id, describedBy) => <input id={id} aria-describedby={describedBy} className="pfb-input" style={{ maxWidth: 260 }} type="datetime-local" value={toLocalInput(draft.closesAt)} onChange={(event) => change({ closesAt: event.target.value ? new Date(event.target.value).toISOString() : null }, 'closesAt')} />}
                  </Row>
                  <div style={{ maxWidth: 260 }}><NumberRow label={t('Delete responses after (days)')} min={1} max={3650} placeholder={t('Never')} value={draft.keepDays ?? undefined} onChange={(days) => { if (days === undefined || (Number.isInteger(days) && days > 0)) change({ keepDays: days ?? null }, 'keepDays') }} /></div>
                  {draft.keepDays && canBeFull(definition) ? <p className="pfb-note">{t('A deleted response gives its place back. Keep responses until the event is over.')}</p> : null}
                </div>
              </section>
              <PlacesSettings />
              {(props.canPay || pays) && <PaymentSettings connection={connection} title={draft.title} followUps={draft.followUps ?? []} />}
              <LinkMaker liveURL={props.liveURL} />
              <section>
                <h2>{t('After someone sends it')}</h2>
                <FollowUps followUps={draft.followUps ?? []} actions={props.actions ?? []} me={props.me} title={draft.title} onChange={(followUps, tag) => { if (!props.readOnly) change({ followUps }, tag) }} />
              </section>
              {extensions.map(({ name, label, panels, translations }) => panels?.form && (
                <section key={name}>
                  <h2>{label}</h2>
                  <PanelBoundary label={label} translations={translations}>
                    <div className="pfb-stack">
                      <panels.form
                        value={extensionData(draft.extensions, name)} definition={definition} locale={locale} readOnly={props.readOnly === true}
                        onChange={(value) => { if (!props.readOnly) change((draft) => ({ extensions: ops.patch(draft.extensions ?? {}, { [name]: value }) }), `extension:${name}`) }}
                      />
                    </div>
                  </PanelBoundary>
                </section>
              ))}
              <section>
                <h2>{t('Working through responses')}</h2>
                <Stages stages={draft.stages ?? []} onChange={(stages, tag) => { if (!props.readOnly) change({ stages }, tag) }} />
              </section>
              <section>
                <h2>{t('Template')}</h2>
                <Check label={t('Offer this form as a template')} checked={draft.template === true} onChange={(template) => change({ template })} hint={t('Your team can start new forms from it. Changes here don’t touch forms already made.')} />
              </section>
            </div>
          </div>
        ) : (
          <div className="pfb-body">
            <aside className="pfb-side" aria-label={mode === 'design' ? t('Themes') : t('Outline')}>{mode === 'design' ? <Themes themes={[...(themes ?? []), ...builtInThemes.map((theme) => ({ ...theme, name: t(theme.name) }))]} /> : mode === 'test' ? <Outline seen={seen} /> : outline}</aside>
            <main className="pfb-stage">
              {mode === 'build' && <Canvas />}
              {mode === 'design' && <DesignStage page={pageOfSelected} onPage={select} />}
              {mode === 'test' && (
                <>
                <div className="pfb-stage__tools" style={{ justifyContent: 'flex-end' }}><Segments label={t('Screen size')} value={device} options={devices(t)} onChange={setDevice} /></div>
                {untested ? <p role="alert" className="pfb-problem">{t.message(untested)}</p> : pending ? <Waiting /> : <Device device={device}>
                  <PayloadForm
                    key={`${attempt}:${JSON.stringify(given)}`} form={{ id: 'test', version: 1, definition: filled, checks: checksOf(draft.followUps, props.actions ?? []), ...(connection?.ready && { payment: { test: connection.test } }) }} answerChecks={answerChecks} locale={locale} fallbackLocale={defaultLocale} questionTypes={allTypes} components={components} fonts={stacks} messages={messages}
                    serverURL={origin} remember={false} isTest fill={given} send={sendTest} upload={async () => ({ file: 'test' + Math.random().toString(36).slice(2) })} onChange={(_, evaluation) => setSeen(evaluation)}
                  />
                </Device>}
                </>
              )}
            </main>
            <aside ref={panel} className={`pfb-panel${mode === 'build' ? ' pfb-panel--early' : ''}`} aria-label={mode === 'test' ? t('What’s happening') : t('Settings')}>
              {mode === 'build' && <Inspector />}
              {mode === 'design' && <DesignPanel page={pageOfSelected} />}
              {mode === 'test' && seen && <TestPanel seen={seen} given={given} onGiven={setGiven} onRestart={() => start('test')} />}
            </aside>
          </div>
        )}
        {asking === 'unpublish' && (
          <Confirm title={t('Take this form offline?')} action={t('Take it offline')} onClose={() => setAsking(undefined)} onConfirm={async () => {
            const result = await autosave.exclusive(unpublish!)
            if (!result) return
            if (result.ok) { setStatus({ published: false, changed: true }); setNotice(t('The form is offline. Its responses are still here.')) } else setProblems([{ message: result.message ? t.message(result.message) : t('That didn’t work. Try again.') }])
          }}>{t('Visitors can’t open it anymore. Its responses stay, and you can publish it again.')}</Confirm>
        )}
        {asking === 'delete' && <Confirm title={t('Delete this form?')} action={t('Delete')} onClose={() => setAsking(undefined)} onConfirm={props.onDelete!}>{t('This can’t be undone. A form that already has responses can’t be deleted until they are.')}</Confirm>}
      </div>
    </EditorContext>
  )
}

/** A stored time as the browser's own date field wants it. */
function toLocalInput(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/** Points the plugin's own pictures at the API of this site. */
export const withArt = (definition: FormDefinition, from: string, to: string): FormDefinition =>
  from === to ? definition : (JSON.parse(JSON.stringify(definition).replaceAll(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1))) as FormDefinition)
