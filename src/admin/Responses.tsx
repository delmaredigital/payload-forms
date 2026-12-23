'use client'

import { SetStepNav, useAuth, useConfig, useDocumentInfo, useField, useFormFields } from '@payloadcms/ui'
import type { ClientCollectionConfig } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createRequest, type Request } from './request.js'
import { plain } from '../builder/meta.js'
import * as ops from '../builder/ops.js'
import { builderStyles } from '../builder/styles.js'
import { Check, Confirm, IconButton, Segments, Select, SelectRow, TextRow } from '../builder/ui.js'
import { answerText, createQuestionTypes, isRecord, readStages, sayStage, type Stage, type QuestionTypes, type Answers, type Choice, type FileAnswer, type FollowUp, type FormDefinition, type Question } from '../core/index.js'
import { AdminExtensions, PanelBoundary } from '../extend/context.js'
import { typesOf } from '../react/extensions.js'
import type { BuilderSettings } from '../server/options.js'

type Id = number | string
export interface Version { id: Id; number: number; definition: FormDefinition }
interface Response_ { id: Id; version: Id; answers: Answers | { encrypted: string }; status: 'new' | 'open' | 'done'; stage?: string | null; assignee?: Id | null; booking?: Booking | null; withheld?: string[] | null; note?: string | null; createdAt: string; locale?: string | null }
interface Delivery { id: Id; followUp: FollowUp; status: 'waiting' | 'sending' | 'sent' | 'failed'; attempts: number; error?: string | null; nextAttemptAt?: string | null; record?: { collection: string; id: Id } | null }

/** Someone who can be given a response. */
interface Person { id: Id; name: string }
type Booking = 'confirmed' | 'waiting' | 'canceled'
interface Places { pools: { pool: string; max: number; taken: number }[]; waiting?: number; waitingList?: boolean }

const PAGE = 25
const BOOKINGS: Record<Booking, string> = { confirmed: 'Has a place', waiting: 'Waiting', canceled: 'Canceled' }
const when = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const answersOf = ({ answers }: Pick<Response_, 'answers'>): Answers => (isRecord(answers) && !('encrypted' in answers && Object.keys(answers).length === 1) ? answers : {})
export const labelOf = (question: Question) => plain(question.label) || 'Untitled'

/** The built-in question types and those of the extensions, so the inbox can show every answer the way it is meant. */
export function useTypes(): QuestionTypes {
  const extensions = useContext(AdminExtensions)
  return useMemo(() => createQuestionTypes(typesOf(extensions.map(({ name, visitor }) => ({ name, ...visitor })))), [extensions])
}

/** The questions to show: the newest version's first, then those that were removed. */
export function questionsOf(versions: readonly Version[], types: QuestionTypes) {
  const found = new Map<string, { question: Question; removed: boolean }>()
  versions.forEach(({ definition }, age) => ops.listQuestions(definition).forEach(({ question }) => {
    if (!found.has(question.id) && ops.typesFor(definition, types).get(question.type)?.kind !== 'none') found.set(question.id, { question, removed: age > 0 })
  }))
  return [...found.values()]
}

/** One response, with the wording of the version that was answered. */
function AnswerList({ definition, answers, withheld, files }: { definition: FormDefinition; answers: Answers; withheld: readonly string[]; /** Where the files of visitors are. */ files: string }) {
  const types = ops.typesFor(definition, useTypes())
  const answered = ops.listQuestions(definition).filter(({ question }) => question.id in answers || withheld.includes(question.id))
  if (!answered.length) return <p style={{ color: 'var(--mut)' }}>No answers.</p>
  return (
    <dl className="pfb-answers">
      {answered.map(({ question }) => {
        if (withheld.includes(question.id)) return <div key={question.id}><dt>{labelOf(question)}</dt><dd style={{ color: 'var(--mut)' }}>Restricted. You can’t see whether or how this was answered.</dd></div>
        const text = answerText(question, answers[question.id], types)
        return <div key={question.id}><dt>{labelOf(question)}</dt><dd>{question.type === 'email' ? <a href={`mailto:${encodeURIComponent(text)}`}>{text}</a> : question.type === 'file' && Array.isArray(answers[question.id]) ? <ul className="pfb-files">{(answers[question.id] as FileAnswer[]).map(({ id, name }) => <li key={id}><a href={`${files}/${id}/open`} download={name}>{name}</a></li>)}</ul> : question.type === 'phone' ? <a href={`tel:${text.replace(/[^\d+]/g, '')}`}>{text}</a> : text}</dd></div>
      })}
    </dl>
  )
}

export function useSettings(slug: string | undefined) {
  const { config, getEntityConfig } = useConfig()
  const custom = slug ? (getEntityConfig({ collectionSlug: slug }) as ClientCollectionConfig | null)?.admin?.custom?.payloadForms as BuilderSettings | undefined : undefined
  const { serverURL, routes } = config
  const request = useMemo(() => createRequest(formatAdminURL({ apiRoute: routes.api, path: '', serverURL })), [routes.api, serverURL])
  const page = useCallback((path: string) => formatAdminURL({ adminRoute: routes.admin, path: path as `/${string}` }), [routes.admin])
  return { settings: custom, request, page }
}

/** What a filter or a menu says about where a response is: a status, or `stage:` and one of the form's own. */
const placeOf = ({ status, stage }: Pick<Response_, 'status' | 'stage'>, stages: readonly Stage[]) => (stages.some(({ id }) => id === stage) ? `stage:${stage}` : status)
const moveTo = (place: string, stages: readonly Stage[]): Partial<Response_> => (place.startsWith('stage:') ? { stage: place.slice(6), status: stages.find(({ id }) => id === place.slice(6))?.done ? 'done' : 'open' } : { status: place as Response_['status'], stage: null })
/** Where a response can go. "Done" would say nothing next to the form's own words for it. */
const placesToGo = (stages: readonly Stage[]) => [{ value: 'new', label: 'New' }, ...stages.map(({ id, name }) => ({ value: `stage:${id}`, label: name })), ...(stages.some(({ done }) => done) ? [] : [{ value: 'done', label: 'Done' }])]

/** The responses to one form, as a tab of the form. */
export function FormResponses() {
  const { id, collectionSlug, title } = useDocumentInfo()
  const { settings, request, page } = useSettings(collectionSlug)
  const { user } = useAuth()
  const { getEntityConfig } = useConfig()
  if (id === undefined || !settings) return null
  // Without a choice of the site, Payload says `id` here, which tells nobody who it is.
  const nameField = settings.users && (getEntityConfig({ collectionSlug: settings.users }) as ClientCollectionConfig | null)?.admin?.useAsTitle
  return (
    <>
      <SetStepNav nav={[{ label: 'Forms', url: `/collections/${collectionSlug}` }, { label: title || 'Untitled form', url: `/collections/${collectionSlug}/${id}` }, { label: 'Responses' }]} />
      <Inbox form={id} settings={settings} request={request} adminPage={page} me={user && user.collection === settings.users ? user.id : undefined} nameField={nameField && nameField !== 'id' ? nameField : undefined} />
    </>
  )
}

export function Inbox({ form, settings: { slugs, actions, encrypted, users }, request, adminPage, me, nameField = 'email' }: {
  form: Id; settings: Pick<BuilderSettings, 'slugs' | 'actions' | 'encrypted' | 'users'>; request: Request; adminPage: (path: string) => string
  /** Who is looking, if responses can be given to them. */
  me?: Id
  /** The field that names a person. */
  nameField?: string
}) {
  const [versions, setVersions] = useState<Version[]>([])
  const [list, setList] = useState<{ docs: Response_[]; totalDocs: number; totalPages: number }>()
  const [status, setStatus] = useState('')
  const [assignee, setAssignee] = useState('')
  const [stages, setStages] = useState<Stage[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [booking, setBooking] = useState('')
  const [places, setPlaces] = useState<Places>({ pools: [] })
  const [search, setSearch] = useState('')
  const [number, setNumber] = useState(1)
  const [open, setOpen] = useState<Id>()
  const [picked, setPicked] = useState<ReadonlySet<Id>>(new Set())
  const [deleting, setDeleting] = useState<readonly Id[]>()
  const [problem, setProblem] = useState('')
  const latest = useRef(0)
  const types = useTypes()

  const load = useCallback(async () => {
    const turn = ++latest.current
    const where = new URLSearchParams({ depth: '0', limit: String(PAGE), page: String(number), sort: '-createdAt', 'where[and][0][form][equals]': String(form) })
    if (status.startsWith('stage:')) where.set('where[and][1][stage][equals]', status.slice(6))
    else if (status) where.set('where[and][1][status][equals]', status)
    if (assignee) where.set(assignee === 'none' ? 'where[and][4][assignee][exists]' : 'where[and][4][assignee][equals]', assignee === 'none' ? 'false' : assignee)
    if (booking === 'confirmed') {
      where.set('where[and][3][or][0][booking][equals]', 'confirmed')
      // Those from before the form could be full.
      where.set('where[and][3][or][1][booking][exists]', 'false')
    } else if (booking) where.set('where[and][3][booking][equals]', booking)
    // Whoever has waited longest comes first.
    if (booking === 'waiting') where.set('sort', 'createdAt')
    if (search.trim()) where.set('where[and][2][search][like]', search.trim())
    const result = await request<{ docs: Response_[]; totalDocs: number; totalPages: number }>(`/${slugs.responses}?${where}`)
    // A slower, older search must not replace a newer one.
    if (turn !== latest.current) return
    if (!result.ok) return setProblem(result.message ?? 'The responses couldn’t be loaded. Try again.')
    setProblem('')
    setList(result.data)
    // Deleting the last ones on a page leaves it empty.
    if (!result.data.docs.length && number > 1) setNumber(Math.max(1, result.data.totalPages))
  }, [request, slugs.responses, form, status, assignee, booking, search, number])
  const loadPlaces = useCallback(async () => {
    const result = await request<Places>(`/${slugs.forms}/${form}/places`)
    if (result.ok && Array.isArray(result.data?.pools)) setPlaces(result.data)
  }, [request, slugs.forms, form])
  // Also after something was deleted or given back.
  useEffect(() => { void loadPlaces() }, [loadPlaces, list?.totalDocs])
  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 250 : 0)
    return () => clearTimeout(timer)
  }, [load, search])
  useEffect(() => {
    const where = new URLSearchParams({ depth: '0', pagination: 'false', sort: '-number', 'where[form][equals]': String(form) })
    void request<{ docs: Version[] }>(`/${slugs.versions}?${where}`).then((result) => { if (result.ok) setVersions(result.data.docs) })
  }, [request, slugs.versions, form])

  useEffect(() => {
    void request<{ stages?: unknown }>(`/${slugs.forms}/${form}?depth=0&draft=false`).then((result) => { if (result.ok) setStages(readStages(result.data?.stages)) })
  }, [request, slugs.forms, form])
  useEffect(() => {
    if (!users) return
    void request<{ docs?: Record<string, unknown>[] }>(`/${users}?depth=0&limit=200&sort=${encodeURIComponent(nameField)}`).then((result) => {
      // Some sites let people see only themselves. Then they can still take a response.
      if (!result.ok || !Array.isArray(result.data?.docs)) return
      const found = result.data.docs.map((person) => ({ id: person.id as Id, name: String(person[nameField] || person.name || person.email || `Person ${String(person.id)}`) }))
      // On a large team, whoever is looking may not be among the first.
      setPeople(me === undefined || found.some(({ id }) => id === me) ? found : [{ id: me, name: 'Me' }, ...found])
    })
  }, [request, users, nameField, me])
  const personOf = (id: Id) => (id === me ? 'Me' : people.find((person) => person.id === id)?.name ?? 'Someone else')
  // Oneself first: that's the one people look for.
  const team = [...people.filter(({ id }) => id === me).map(({ id }) => ({ value: String(id), label: 'Me' })), ...people.filter(({ id }) => id !== me).map(({ id, name }) => ({ value: String(id), label: name }))]
  const assign = (value: string): Partial<Response_> => ({ assignee: people.find(({ id }) => String(id) === value)?.id ?? null })
  const columns = useMemo(() => questionsOf(versions, types), [versions, types])
  const change = async (ids: readonly Id[], changes: Partial<Response_>) => {
    const before = new Map(list?.docs.map((doc) => [doc.id, doc]))
    setList((list) => list && { ...list, docs: list.docs.map((doc) => (ids.includes(doc.id) ? { ...doc, ...changes } : doc)) })
    const results = await Promise.all(ids.map((id) => request(`/${slugs.responses}/${id}?depth=0`, 'PATCH', changes)))
    const failed = results.find((result) => !result.ok)
    if (failed) {
      // Only what wasn't saved goes back.
      const wrong = new Set(ids.filter((_, index) => !results[index]!.ok))
      setList((list) => list && { ...list, docs: list.docs.map((doc) => (wrong.has(doc.id) ? before.get(doc.id) ?? doc : doc)) })
      setProblem((!failed.ok && failed.message) || 'That wasn’t saved. Try again.')
    }
    return !failed
  }
  const remove = async (ids: readonly Id[]) => {
    const results = await Promise.all(ids.map((id) => request(`/${slugs.responses}/${id}`, 'DELETE')))
    const failed = results.find((result) => !result.ok)
    if (failed) setProblem((!failed.ok && failed.message) || 'Not everything could be deleted. Try again.')
    setPicked(new Set())
    if (open !== undefined && ids.includes(open)) setOpen(undefined)
    await load()
  }
  /** Gives someone a place, or cancels it. Resolves to what went wrong, if anything. */
  const book = async (id: Id, booking: 'confirmed' | 'canceled', over: boolean): Promise<'full' | 'failed' | undefined> => {
    const result = await request<{ booking: Booking }>(`/${slugs.responses}/${id}/place`, 'POST', { booking, over })
    if (!result.ok && result.status === 409 && result.message === 'It’s full.') return 'full'
    if (!result.ok) { setProblem(result.message ?? 'That didn’t work. Try again.'); return 'failed' }
    setProblem('')
    setList((list) => list && { ...list, docs: list.docs.map((doc) => (doc.id === id ? { ...doc, booking: result.data.booking } : doc)) })
    void loadPlaces()
    return undefined
  }
  const docs = list?.docs ?? []
  const limited = places.pools.length > 0 || docs.some(({ booking }) => booking)
  const nameOf = (pool: string) => {
    const [question, choice] = pool.split(':')
    const found = choice === undefined ? undefined : columns.find((column) => column.question.id === question)?.question
    return choice === undefined ? 'Places' : plain((found?.settings?.choices as Choice[] | undefined)?.find(({ id }) => id === choice)?.label) || choice
  }
  const filter = (next: () => void) => { next(); setNumber(1); setPicked(new Set()); setOpen(undefined) }
  const canAssign = people.length > 0
  const assigned = docs.some((doc) => doc.assignee !== undefined && doc.assignee !== null)
  const at = docs.findIndex(({ id }) => id === open)
  const current = docs[at]
  const all = docs.length > 0 && docs.every(({ id }) => picked.has(id))
  const ids = [...picked]

  return (
    <div className="pfb pfb-inbox">
      <style href="payload-forms-builder" precedence="medium">{builderStyles}</style>
      <div className="pfb-inbox__bar">
        {stages.length ? <div className="pfb-inbox__place"><Select aria-label="Stage" value={status} options={[{ value: '', label: 'All stages' }, ...placesToGo(stages), ...(stages.some(({ done }) => done) ? [{ value: 'done', label: 'Everything finished' }] : [])]} onChange={(value) => filter(() => setStatus(value))} /></div>
          : <Segments label="Status" value={status} options={[{ value: '', label: 'All' }, { value: 'new', label: 'New' }, { value: 'done', label: 'Done' }]} onChange={(value) => filter(() => setStatus(value))} />}
        {canAssign && <div className="pfb-inbox__place"><Select aria-label="Assigned to" value={assignee} options={[{ value: '', label: 'Assigned to anyone' }, { value: 'none', label: 'Assigned to nobody' }, ...team]} onChange={(value) => filter(() => setAssignee(value))} /></div>}
        {limited && <div className="pfb-inbox__place"><Select aria-label="Place" value={booking} options={[{ value: '', label: 'With or without a place' }, ...Object.entries(BOOKINGS).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter(() => setBooking(value))} /></div>}
        {!encrypted && <input className="pfb-input" type="search" aria-label="Search responses" placeholder="Search responses" value={search} onChange={(event) => filter(() => setSearch(event.target.value))} />}
        <span role="status" className="pfb-status">{list ? `${list.totalDocs} ${list.totalDocs === 1 ? 'response' : 'responses'}` : 'Loading…'}</span>
        <a className="pfb-button" href={request.url(`/${slugs.forms}/${form}/export${status || booking || assignee ? `?${new URLSearchParams({ ...(status && (status.startsWith('stage:') ? { stage: status.slice(6) } : { status })), ...(assignee && { assignee }), ...(booking && { booking }) })}` : ''}`)} download>Download{status === 'new' ? ' new' : status === 'done' ? ' done' : ''} as CSV</a>
      </div>
      {places.pools.length > 0 && (
        <ul className="pfb-inbox__places" aria-label="Places">
          {places.pools.map(({ pool, max, taken }) => <li key={pool} data-full={taken >= max || undefined}><span>{nameOf(pool)}</span> <strong>{taken} of {max}</strong>{taken > max ? ` (${taken - max} too many)` : taken === max ? ' (full)' : ''}</li>)}
          {Boolean(places.waitingList || places.waiting) && <li><span>Waiting</span> <strong>{places.waiting}</strong></li>}
        </ul>
      )}
      {problem && <p role="alert" className="pfb-note pfb-note--bad"><span>{problem}</span><button type="button" className="pfb-link" onClick={() => void load()}>Try again</button></p>}
      {picked.size > 0 && (
        <div className="pfb-note" role="group" aria-label="Selected responses">
          <span>{picked.size} selected</span>
          <span className="pfb-inbox__bulk">
            {stages.length ? <Select aria-label="Move to a stage" value="" options={[{ value: '', label: 'Move to…' }, ...placesToGo(stages)]} onChange={(value) => { if (value) void change(ids, moveTo(value, stages)).then(() => setPicked(new Set())) }} /> : (
              <>
                <button type="button" className="pfb-link" onClick={() => void change(ids, { status: 'done' }).then(() => setPicked(new Set()))}>Mark as done</button>
                <button type="button" className="pfb-link" onClick={() => void change(ids, { status: 'new' }).then(() => setPicked(new Set()))}>Mark as new</button>
              </>
            )}
            {canAssign && <Select aria-label="Assign to" value="" options={[{ value: '', label: 'Assign to…' }, ...team, { value: 'none', label: 'Nobody' }]} onChange={(value) => { if (value) void change(ids, assign(value)).then(() => setPicked(new Set())) }} />}
            <button type="button" className="pfb-link" onClick={() => setDeleting(ids)}>Delete</button>
          </span>
        </div>
      )}
      <div className={`pfb-inbox__body${current ? ' pfb-inbox__body--open' : ''}`}>
        {docs.length ? (
          // Scrolls sideways, so it has to be reachable with the keyboard.
          <div className="pfb-table" tabIndex={0} role="region" aria-label="Responses">
            <table>
              <thead><tr>
                <th scope="col"><input type="checkbox" aria-label="Select all on this page" checked={all} onChange={() => setPicked(all ? new Set() : new Set(docs.map(({ id }) => id)))} /></th>
                <th scope="col">Sent</th><th scope="col">{stages.length ? 'Stage' : 'Status'}</th>{assigned && <th scope="col">Assigned to</th>}{limited && <th scope="col">Place</th>}
                {columns.map(({ question, removed }) => <th key={question.id} scope="col" title={labelOf(question)}>{labelOf(question)}{removed && <span className="pfb-removed"> (removed)</span>}</th>)}
              </tr></thead>
              <tbody>
                {docs.map((doc) => {
                  const answers = answersOf(doc)
                  const definition = versions.find(({ id }) => id === doc.version)?.definition
                  const asked = new Map(definition ? ops.listQuestions(definition).map(({ question }) => [question.id, question]) : [])
                  return (
                    // A click anywhere opens it. The button inside does the same for the keyboard.
                    <tr key={doc.id} data-new={doc.status === 'new'} aria-current={doc.id === open || undefined} onClick={(event) => { if (!(event.target as HTMLElement).closest('input,button')) setOpen(doc.id) }}>
                      <td><input type="checkbox" aria-label={`Select the response of ${when(doc.createdAt)}`} checked={picked.has(doc.id)} onChange={() => setPicked((old) => { const next = new Set(old); if (!next.delete(doc.id)) next.add(doc.id); return next })} /></td>
                      <td><button type="button" className="pfb-link" onClick={() => setOpen(doc.id)}>{when(doc.createdAt)}</button></td>
                      <td>{sayStage(stages, doc)}</td>
                      {assigned && <td>{doc.assignee === undefined || doc.assignee === null ? '' : personOf(doc.assignee)}</td>}
                      {limited && <td>{BOOKINGS[doc.booking ?? 'confirmed']}</td>}
                      {columns.map(({ question }) => <td key={question.id}>{doc.withheld?.includes(question.id) ? <span style={{ color: 'var(--mut)' }}>Restricted</span> : question.id in answers ? answerText(asked.get(question.id) ?? question, answers[question.id], ops.typesFor(definition ?? versions[0]!.definition, types)) : ''}</td>)}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : list && (
          <div className="pfb-empty"><h2>{status || search || booking || assignee ? 'Nothing matches' : 'No responses yet'}</h2><p>{status || search || booking || assignee ? 'Try another filter or search.' : 'They show up here as soon as someone sends the form.'}</p></div>
        )}
        {current && (
          <aside className="pfb-detail" aria-label="Response">
            <Detail
              key={current.id} form={form} response={current} definition={versions.find(({ id }) => id === current.version)?.definition} request={request} slugs={slugs} actions={actions} adminPage={adminPage}
              stages={stages} team={team} onAssign={(value) => void change([current.id], assign(value))} assignedTo={current.assignee === undefined || current.assignee === null ? '' : personOf(current.assignee)}
              onBook={limited ? (booking, over) => book(current.id, booking, over) : undefined}
              onChange={(changes) => change([current.id], changes)} onDelete={() => setDeleting([current.id])} onClose={() => setOpen(undefined)}
              onPrevious={at > 0 ? () => setOpen(docs[at - 1]!.id) : undefined} onNext={at < docs.length - 1 ? () => setOpen(docs[at + 1]!.id) : undefined}
            />
          </aside>
        )}
      </div>
      {list && list.totalPages > 1 && (
        <nav className="pfb-pages" aria-label="Pages of responses">
          <button type="button" className="pfb-button" disabled={number <= 1} onClick={() => { setNumber(number - 1); setPicked(new Set()) }}>Newer</button>
          <span>Page {number} of {list.totalPages}</span>
          <button type="button" className="pfb-button" disabled={number >= list.totalPages} onClick={() => { setNumber(number + 1); setPicked(new Set()) }}>Older</button>
        </nav>
      )}
      {deleting && <Confirm title={deleting.length === 1 ? 'Delete this response?' : `Delete ${deleting.length} responses?`} action="Delete" onClose={() => setDeleting(undefined)} onConfirm={() => void remove(deleting)}>This can’t be undone.</Confirm>}
    </div>
  )
}

function Detail({ form, response, definition, request, slugs, actions, adminPage, stages, team, assignedTo, onAssign, onBook, onChange, onDelete, onClose, onPrevious, onNext }: {
  form: Id; response: Response_; definition: FormDefinition | undefined; request: Request; slugs: BuilderSettings['slugs']; actions: BuilderSettings['actions']; adminPage: (path: string) => string
  stages: readonly Stage[]; team: readonly { value: string; label: string }[]; /** In words, empty for nobody. */ assignedTo: string; onAssign: (person: string) => void
  /** Only for forms that can be full. */
  onBook?: (booking: 'confirmed' | 'canceled', over: boolean) => Promise<'full' | 'failed' | undefined>
  onChange: (changes: Partial<Response_>) => Promise<boolean>; onDelete: () => void; onClose: () => void; onPrevious?: () => void; onNext?: () => void
}) {
  const extensions = useContext(AdminExtensions)
  const [note, setNote] = useState(response.note ?? '')
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [trying, setTrying] = useState<Id>()
  const [asking, setAsking] = useState<'cancel' | 'over'>()
  const [busy, setBusy] = useState(false)
  const booking = response.booking ?? 'confirmed'
  const place = placeOf(response, stages)
  const options = placesToGo(stages)
  const person = response.assignee === undefined || response.assignee === null ? '' : String(response.assignee)
  const load = useCallback(async () => {
    const where = new URLSearchParams({ depth: '0', pagination: 'false', sort: 'createdAt', 'where[response][equals]': String(response.id) })
    const result = await request<{ docs: Delivery[] }>(`/${slugs.deliveries}?${where}`)
    if (result.ok) setDeliveries(result.data.docs)
  }, [request, slugs.deliveries, response.id])
  useEffect(() => { void load() }, [load])
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  // A note must not get lost when someone moves on without leaving the field first.
  const unsaved = useRef<() => void>(() => {})
  unsaved.current = () => { if (note !== (response.note ?? '')) void onChange({ note }) }
  useEffect(() => () => unsaved.current(), [])

  const book = async (wanted: 'confirmed' | 'canceled', over = false) => {
    setBusy(true)
    const problem = await onBook!(wanted, over)
    setBusy(false)
    if (problem === 'full') setAsking('over')
    // Getting a place can send emails.
    else if (!problem) await load()
  }
  const retry = async (id: Id) => {
    setTrying(id)
    await request(`/${slugs.responses}/${response.id}/follow-ups/${id}/retry`, 'POST')
    await load()
    setTrying(undefined)
  }
  const name = ({ followUp }: Delivery) => (followUp.type === 'email' ? ('question' in followUp.to ? 'Email to the visitor' : `Email to ${followUp.to.addresses.join(', ')}`) : actions.find((action) => action.name === followUp.action)?.label ?? followUp.action)
  const locked = isRecord(response.answers) && typeof response.answers.encrypted === 'string'
  return (
    <div className="pfb-stack">
      <div className="pfb-panel__head">
        <h2 ref={heading} tabIndex={-1}>{when(response.createdAt)}</h2>
        <div className="pfb-panel__actions">
          <IconButton icon="up" label="Newer response" disabled={!onPrevious} onClick={() => onPrevious?.()} />
          <IconButton icon="down" label="Older response" disabled={!onNext} onClick={() => onNext?.()} />
          <IconButton icon="bin" label="Delete" onClick={onDelete} />
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
      </div>
      {!stages.length && <Check label="Done" checked={response.status === 'done'} onChange={(done) => void onChange({ status: done ? 'done' : 'new' })} />}
      {(stages.length > 0 || team.length > 0) && (
        <div className="pfb-work">
          {stages.length > 0 && <SelectRow label="Stage" value={place} options={[...(options.some(({ value }) => value === place) ? [] : [{ value: place, label: sayStage(stages, response) }]), ...options]} onChange={(value) => void onChange(moveTo(value, stages))} />}
          {team.length > 0 && <SelectRow label="Assigned to" value={person} options={[{ value: '', label: 'Nobody' }, ...(person && !team.some(({ value }) => value === person) ? [{ value: person, label: assignedTo }] : []), ...team]} onChange={onAssign} />}
        </div>
      )}
      {onBook && (
        <div className="pfb-booking">
          <span>{BOOKINGS[booking]}</span>
          {booking === 'confirmed' ? <button type="button" className="pfb-link" disabled={busy} onClick={() => setAsking('cancel')}>Cancel the place</button> : <button type="button" className="pfb-link" disabled={busy} onClick={() => void book('confirmed')}>Give a place</button>}
          {booking === 'waiting' && <button type="button" className="pfb-link" disabled={busy} onClick={() => setAsking('cancel')}>Take off the list</button>}
        </div>
      )}
      {asking === 'cancel' && <Confirm title={booking === 'waiting' ? 'Take them off the waiting list?' : 'Cancel this place?'} action={booking === 'waiting' ? 'Take off the list' : 'Cancel the place'} onClose={() => setAsking(undefined)} onConfirm={() => void book('canceled')}>{booking === 'waiting' ? '' : 'Someone else can have it then. '}The answers stay, and nobody is told automatically.</Confirm>}
      {asking === 'over' && <Confirm title="It’s full. Give them a place anyway?" action="Give a place anyway" onClose={() => setAsking(undefined)} onConfirm={() => void book('confirmed', true)}>There will be more people than places.</Confirm>}
      {locked ? <p className="pfb-problem">These answers can’t be read with the current key.</p> : definition && <AnswerList definition={definition} answers={answersOf(response)} withheld={response.withheld ?? []} files={request.url(`/${slugs.files}`)} />}
      {deliveries.length > 0 && (
        <div>
          <h3>What happened next</h3>
          {deliveries.map((delivery) => (
            <div key={delivery.id} className="pfb-log">
              <div className="pfb-log__top"><span>{name(delivery)}</span><span>{{ sent: 'Done', sending: 'Working on it', waiting: delivery.attempts ? 'Trying again' : 'Waiting', failed: 'Didn’t work' }[delivery.status]}</span></div>
              {delivery.status !== 'sent' && delivery.error && <p>{delivery.error}</p>}
              {delivery.record && <p><a href={adminPage(`/collections/${delivery.record.collection}/${delivery.record.id}`)}>Open the record</a></p>}
              {delivery.status !== 'sent' && delivery.status !== 'sending' && (delivery.attempts > 0 || delivery.status === 'failed') && <button type="button" className="pfb-link" disabled={trying === delivery.id} onClick={() => void retry(delivery.id)}>{trying === delivery.id ? 'Trying…' : 'Try again now'}</button>}
            </div>
          ))}
        </div>
      )}
      {definition && extensions.map(({ name, label, panels }) => panels?.response && (
        <PanelBoundary key={name} label={label}>
          <panels.response form={form} response={{ id: response.id, status: response.status, stage: response.stage, createdAt: response.createdAt, locale: response.locale, answers: answersOf(response), withheld: response.withheld ?? [] }} definition={definition} request={request} adminURL={adminPage} />
        </PanelBoundary>
      ))}
      <div onBlur={() => unsaved.current()}><TextRow label="Note" lines={3} value={note} placeholder="Only your team sees this" onChange={setNote} /></div>
    </div>
  )
}

/** Readable answers on the page of a single response. */
export function AnswersField({ path }: { path: string }) {
  const { value } = useField<Answers | { encrypted: string }>({ path })
  const version = useFormFields(([fields]) => fields?.version?.value) as Id | { id: Id } | undefined
  const withheld = useFormFields(([fields]) => fields?.withheld?.value) as string[] | undefined
  const { collectionSlug } = useDocumentInfo()
  const { settings, request } = useSettings(collectionSlug)
  const id = isRecord(version) ? (version as { id: Id }).id : version
  const [definition, setDefinition] = useState<FormDefinition>()
  useEffect(() => {
    if (id === undefined || !settings) return
    void request<Version>(`/${settings.slugs.versions}/${id}?depth=0`).then((result) => { if (result.ok) setDefinition(result.data.definition) })
  }, [id, settings, request])
  return (
    <div className="pfb pfb-inbox">
      <style href="payload-forms-builder" precedence="medium">{builderStyles}</style>
      {definition && value && (typeof (value as { encrypted?: unknown }).encrypted === 'string' ? <p className="pfb-problem">These answers can’t be read with the current key.</p> : <AnswerList definition={definition} answers={value as Answers} withheld={Array.isArray(withheld) ? withheld : []} files={request.url(`/${settings?.slugs.files}`)} />)}
    </div>
  )
}
