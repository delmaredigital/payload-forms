'use client'

import { SetStepNav, useAuth, useConfig, useDocumentInfo, useField, useFormFields } from '@payloadcms/ui'
import type { ClientCollectionConfig } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ATTENTION, NO_PLACE, PaymentCell, PaymentDetails, PAYMENTS, paymentWhere, type Paying } from './Money.js'
import { createRequest, type Request } from './request.js'
import { useTitle } from './useTitle.js'
import { AdminLanguage } from './AdminLanguage.js'
import { plain, sayAnswer } from '../builder/meta.js'
import * as ops from '../builder/ops.js'
import { builderStyles } from '../builder/styles.js'
import { mark, useT, type Translate } from '../builder/translate.js'
import { Check, Confirm, IconButton, Segments, Select, SelectRow, TextRow, Waiting } from '../builder/ui.js'
import { createQuestionTypes, extensionOf, isOwed, isPaid, isRecord, placeLimits, readStages, sayStage, sourcedQuestions, withChosen, type Stage, type QuestionTypes, type Answers, type Choice, type FileAnswer, type FollowUp, type FormDefinition, type LocalizedText, type Question } from '../core/index.js'
import { AdminExtensions, PanelBoundary } from '../extend/context.js'
import { typesOf } from '../react/extensions.js'
import type { BuilderSettings } from '../server/options.js'

type Id = number | string
export interface Version { id: Id; number: number; definition: FormDefinition }
interface Response_ extends Paying { id: Id; version: Id; answers: Answers | { encrypted: string }; chosen?: unknown; status: 'new' | 'open' | 'done'; stage?: string | null; assignee?: Id | null; booking?: Booking | null; withheld?: string[] | null; note?: string | null; createdAt: string; locale?: string | null }
interface Delivery { id: Id; followUp: FollowUp; status: 'waiting' | 'sending' | 'sent' | 'failed'; attempts: number; error?: string | null; nextAttemptAt?: string | null; record?: { collection: string; id: Id } | null }

/** Someone who can be given a response. */
interface Person { id: Id; name: string }
type Booking = 'confirmed' | 'waiting' | 'canceled'
interface Places { pools: { pool: string; /** Of a choice that comes from a collection. */ label?: LocalizedText; max: number; taken: number; /** What is free is for those who wait. */ kept?: boolean }[]; waiting?: number; waitingList?: boolean }

const PAGE = 25
const BOOKINGS: Record<Booking, string> = { confirmed: mark('Has a place'), waiting: mark('Waiting'), canceled: mark('Canceled') }
const KEPT = mark('Kept until they pay')
/** The year only when it isn't this one. */
const when = (date: string, { locale }: Translate) => {
  const at = new Date(date)
  return at.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}
const answersOf = ({ answers }: Pick<Response_, 'answers'>): Answers => (isRecord(answers) && !('encrypted' in answers && Object.keys(answers).length === 1) ? answers : {})
/** The version that was answered, with the choices they saw. */
const definitionOf = (versions: readonly Version[], { version, chosen }: Pick<Response_, 'version' | 'chosen'>) => { const found = versions.find(({ id }) => id === version); return found && withChosen(found.definition, chosen) }
export const labelOf = (question: Question, t: Translate) => plain(question.label) || t('Untitled')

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
  const t = useT()
  const types = ops.typesFor(definition, useTypes())
  const answered = ops.listQuestions(definition).filter(({ question }) => question.id in answers || withheld.includes(question.id))
  if (!answered.length) return <p style={{ color: 'var(--mut)' }}>{t('No answers.')}</p>
  return (
    <dl className="pfb-answers">
      {answered.map(({ question }) => {
        if (withheld.includes(question.id)) return <div key={question.id}><dt>{labelOf(question, t)}</dt><dd style={{ color: 'var(--mut)' }}>{t('Restricted. You can’t see whether or how this was answered.')}</dd></div>
        const text = sayAnswer(question, answers[question.id], types, t)
        return <div key={question.id}><dt>{labelOf(question, t)}</dt><dd>{question.type === 'email' ? <a href={`mailto:${encodeURIComponent(text)}`}>{text}</a> : question.type === 'file' && Array.isArray(answers[question.id]) ? <ul className="pfb-files">{(answers[question.id] as FileAnswer[]).map(({ id, name }) => <li key={id}><a href={`${files}/${id}/open`} download={name}>{name}</a></li>)}</ul> : question.type === 'phone' ? <a href={`tel:${text.replace(/[^\d+]/g, '')}`}>{text}</a> : text}</dd></div>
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
/** Where a response is, in words. The team's own names for it stay as they are. */
const sayPlace = (stages: readonly Stage[], response: Pick<Response_, 'status' | 'stage'>, t: Translate) => stages.find(({ id }) => id === response.stage)?.name ?? t(sayStage([], response))
/** Where a response can go. "Done" would say nothing next to the form's own words for it. */
const placesToGo = (stages: readonly Stage[], t: Translate) => [{ value: 'new', label: t('New') }, ...stages.map(({ id, name }) => ({ value: `stage:${id}`, label: name })), ...(stages.some(({ done }) => done) ? [] : [{ value: 'done', label: t('Done') }])]

/** The responses to one form, as a tab of the form. */
export const FormResponses = () => <AdminLanguage><ResponsesTab /></AdminLanguage>
function ResponsesTab() {
  const t = useT()
  const { id, collectionSlug } = useDocumentInfo()
  const { title } = useTitle()
  const { settings, request, page } = useSettings(collectionSlug)
  const { user } = useAuth()
  const { getEntityConfig } = useConfig()
  if (id === undefined || !settings) return null
  // Without a choice of the site, Payload says `id` here, which tells nobody who it is.
  const nameField = settings.users && (getEntityConfig({ collectionSlug: settings.users }) as ClientCollectionConfig | null)?.admin?.useAsTitle
  return (
    <>
      <SetStepNav nav={[{ label: t('Forms'), url: `/collections/${collectionSlug}` }, { label: title || t('Untitled form'), url: `/collections/${collectionSlug}/${id}` }, { label: t('Responses') }]} />
      <Inbox form={id} settings={settings} request={request} adminPage={page} me={user && user.collection === settings.users ? user.id : undefined} nameField={nameField && nameField !== 'id' ? nameField : undefined} />
    </>
  )
}

export function Inbox({ form, settings: { slugs, actions, encrypted, users, payments }, request, adminPage, me, nameField = 'email' }: {
  form: Id; settings: Pick<BuilderSettings, 'slugs' | 'actions' | 'encrypted' | 'users' | 'payments'>; request: Request; adminPage: (path: string) => string
  /** Who is looking, if responses can be given to them. */
  me?: Id
  /** The field that names a person. */
  nameField?: string
}) {
  const t = useT()
  const [versions, setVersions] = useState<Version[]>([])
  const [list, setList] = useState<{ docs: Response_[]; totalDocs: number; totalPages: number }>()
  const [status, setStatus] = useState('')
  const [assignee, setAssignee] = useState('')
  const [stages, setStages] = useState<Stage[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [booking, setBooking] = useState('')
  const [payment, setPayment] = useState('')
  const [places, setPlaces] = useState<Places>({ pools: [] })
  /** What has been answered, also if it went wrong. */
  const [loaded, setLoaded] = useState({ versions: false, places: false, stages: false, people: !users })
  /** The responses don't wait for something that never comes. */
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!list) return
    const timer = setTimeout(() => setWaited(true), 4000)
    return () => clearTimeout(timer)
  }, [list !== undefined])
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
    paymentWhere(where, payment)
    // Whoever has waited longest comes first.
    if (booking === 'waiting') where.set('sort', 'createdAt')
    if (search.trim()) where.set('where[and][2][search][like]', search.trim())
    const result = await request<{ docs: Response_[]; totalDocs: number; totalPages: number }>(`/${slugs.responses}${payment === 'attention' ? '/attention' : ''}?${where}`)
    // A slower, older search must not replace a newer one.
    if (turn !== latest.current) return
    if (!result.ok) return setProblem(result.message ? t.message(result.message) : t('The responses couldn’t be loaded. Try again.'))
    setProblem('')
    setList(result.data)
    // Deleting the last ones on a page leaves it empty.
    if (!result.data.docs.length && number > 1) setNumber(Math.max(1, result.data.totalPages))
  }, [request, slugs.responses, form, status, assignee, booking, payment, search, number])
  const loadPlaces = useCallback(async () => {
    const result = await request<Places>(`/${slugs.forms}/${form}/places`)
    if (result.ok && Array.isArray(result.data?.pools)) setPlaces(result.data)
    setLoaded((old) => ({ ...old, places: true }))
  }, [request, slugs.forms, form])
  // Also after something was deleted or given back.
  useEffect(() => { void loadPlaces() }, [loadPlaces, list?.totalDocs])
  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 250 : 0)
    return () => clearTimeout(timer)
  }, [load, search])
  useEffect(() => {
    const where = new URLSearchParams({ depth: '0', pagination: 'false', sort: '-number', 'where[form][equals]': String(form) })
    void request<{ docs: Version[] }>(`/${slugs.versions}?${where}`).then((result) => {
      if (result.ok) setVersions(result.data.docs)
      setLoaded((old) => ({ ...old, versions: true }))
    })
  }, [request, slugs.versions, form])

  useEffect(() => {
    void request<{ stages?: unknown }>(`/${slugs.forms}/${form}?depth=0&draft=false`).then((result) => {
      if (result.ok) setStages(readStages(result.data?.stages))
      setLoaded((old) => ({ ...old, stages: true }))
    })
  }, [request, slugs.forms, form])
  useEffect(() => {
    if (!users) return
    void request<{ docs?: Record<string, unknown>[] }>(`/${users}?depth=0&limit=200&sort=${encodeURIComponent(nameField)}`).then((result) => {
      setLoaded((old) => ({ ...old, people: true }))
      // Some sites let people see only themselves. Then they can still take a response.
      if (!result.ok || !Array.isArray(result.data?.docs)) return
      const found = result.data.docs.map((person) => ({ id: person.id as Id, name: String(person[nameField] || person.name || person.email || t('Person {id}', { id: String(person.id) })) }))
      // On a large team, whoever is looking may not be among the first.
      setPeople(me === undefined || found.some(({ id }) => id === me) ? found : [{ id: me, name: t('Me') }, ...found])
    })
  }, [request, users, nameField, me])
  const personOf = (id: Id) => (id === me ? t('Me') : people.find((person) => person.id === id)?.name ?? t('Someone else'))
  // Oneself first: that's the one people look for.
  const team = [...people.filter(({ id }) => id === me).map(({ id }) => ({ value: String(id), label: t('Me') })), ...people.filter(({ id }) => id !== me).map(({ id, name }) => ({ value: String(id), label: name }))]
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
      setProblem((!failed.ok && failed.message && t.message(failed.message)) || t('That wasn’t saved. Try again.'))
    }
    return !failed
  }
  const remove = async (ids: readonly Id[]) => {
    const results = await Promise.all(ids.map((id) => request(`/${slugs.responses}/${id}`, 'DELETE')))
    const failed = results.find((result) => !result.ok)
    if (failed) setProblem((!failed.ok && failed.message && t.message(failed.message)) || t('Not everything could be deleted. Try again.'))
    setPicked(new Set())
    if (open !== undefined && ids.includes(open)) setOpen(undefined)
    await load()
  }
  /** Gives someone a place, or cancels it. Resolves to what went wrong, if anything. */
  const book = async (id: Id, booking: 'confirmed' | 'canceled', over: boolean): Promise<Refused | undefined> => {
    const result = await request<{ booking: Booking }>(`/${slugs.responses}/${id}/place`, 'POST', { booking, over })
    if (!result.ok && result.status === 409 && result.message === 'It’s full.') return 'full'
    // Said where they pressed the button: trying again wouldn't help.
    if (!result.ok && result.status === 403 && result.message) return { denied: t.message(result.message) }
    if (!result.ok) { setProblem(result.message ? t.message(result.message) : t('That didn’t work. Try again.')); return 'failed' }
    setProblem('')
    setList((list) => list && { ...list, docs: list.docs.map((doc) => (doc.id === id ? { ...doc, booking: result.data.booking } : doc)) })
    void loadPlaces()
    return undefined
  }
  const docs = list?.docs ?? []
  const limited = places.pools.length > 0 || docs.some(({ booking }) => booking)
  /** Everything at once, so nothing moves while someone is about to click it. */
  const ready = list !== undefined && (waited || (loaded.versions && loaded.stages && loaded.people && (loaded.places || !versions[0] || (placeLimits(versions[0].definition).size === 0 && !sourcedQuestions(versions[0].definition).length))))
  /** Mostly who it is from. What the team does with a response comes after that. */
  const [first, others] = [columns.slice(0, 2), columns.slice(2)]
  /** Said once above them instead of on each. */
  const onlyTests = docs.some(({ payment }) => payment) && docs.every(({ payment, paymentTest }) => !payment || paymentTest)
  const paid = payments === true && (versions.some(({ definition }) => definition.payment) || docs.some(({ payment }) => payment))
  const nameOf = (pool: string) => {
    const [question, choice] = pool.split(':')
    const found = choice === undefined ? undefined : columns.find((column) => column.question.id === question)?.question
    return choice === undefined ? t('Places') : plain((found?.settings?.choices as Choice[] | undefined)?.find(({ id }) => id === choice)?.label) || choice
  }
  const headOf = ({ question, removed }: (typeof columns)[number]) => <th key={question.id} scope="col" title={labelOf(question, t)}>{labelOf(question, t)}{removed && <span className="pfb-removed"> {t('(removed)')}</span>}</th>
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
        {stages.length ? <div className="pfb-inbox__place"><Select aria-label={t('Stage')} value={status} options={[{ value: '', label: t('All stages') }, ...placesToGo(stages, t), ...(stages.some(({ done }) => done) ? [{ value: 'done', label: t('Everything finished') }] : [])]} onChange={(value) => filter(() => setStatus(value))} /></div>
          : <Segments label={t('Status')} value={status} options={[{ value: '', label: t('All') }, { value: 'new', label: t('New') }, { value: 'done', label: t('Done') }]} onChange={(value) => filter(() => setStatus(value))} />}
        {!encrypted && <input className="pfb-input" type="search" aria-label={t('Search responses')} placeholder={t('Search responses')} value={search} onChange={(event) => filter(() => setSearch(event.target.value))} />}
        {ready && canAssign && <div className="pfb-inbox__place"><Select aria-label={t('Assigned to')} value={assignee} options={[{ value: '', label: t('Assigned to anyone') }, { value: 'none', label: t('Assigned to nobody') }, ...team]} onChange={(value) => filter(() => setAssignee(value))} /></div>}
        {ready && limited && <div className="pfb-inbox__place"><Select aria-label={t('Place')} value={booking} options={[{ value: '', label: t('All places') }, ...Object.entries(BOOKINGS).map(([value, label]) => ({ value, label: t(label) }))]} onChange={(value) => filter(() => setBooking(value))} /></div>}
        {ready && paid && <div className="pfb-inbox__place"><Select aria-label={t('Payment')} value={payment} options={[{ value: '', label: t('All payments') }, { value: 'attention', label: t(ATTENTION) }, ...Object.entries(PAYMENTS).map(([value, label]) => ({ value, label: t(label) })), ...(limited ? [{ value: 'noPlace', label: t(NO_PLACE) }] : [])]} onChange={(value) => filter(() => setPayment(value))} /></div>}
        <span role="status" className="pfb-status">{ready ? t({ one: '{count} response', other: '{count} responses' }, { count: list.totalDocs }) : t('Loading…')}</span>
        <a className="pfb-button" href={request.url(`/${slugs.forms}/${form}/export${status || booking || assignee || payment ? `?${new URLSearchParams({ ...(status && (status.startsWith('stage:') ? { stage: status.slice(6) } : { status })), ...(assignee && { assignee }), ...(booking && { booking }), ...(payment && { payment }) })}` : ''}`)} download>{status === 'new' ? t('Download new as CSV') : status === 'done' ? t('Download done as CSV') : t('Download as CSV')}</a>
      </div>
      {ready && places.pools.length > 0 && (
        <ul className="pfb-inbox__places" aria-label={t('Places')}>
          {places.pools.map(({ pool, label, max, taken, kept }) => <li key={pool} data-full={taken >= max || undefined}><span>{label === undefined ? nameOf(pool) : plain(label, t.locale) || nameOf(pool)}</span> <strong>{t('{taken} of {max}', { taken, max })}</strong>{taken > max ? ` ${t('({count} too many)', { count: taken - max })}` : taken === max ? ` ${t('(full)')}` : kept ? ` ${t('(kept for people who wait)')}` : ''}</li>)}
          {Boolean(places.waitingList || places.waiting) && <li><span>{t('Waiting')}</span> <strong>{places.waiting}</strong></li>}
        </ul>
      )}
      {problem && <p role="alert" className="pfb-note pfb-note--bad"><span>{problem}</span><button type="button" className="pfb-link" onClick={() => void load()}>{t('Try again')}</button></p>}
      {picked.size > 0 && (
        <div className="pfb-note" role="group" aria-label={t('Selected responses')}>
          <span>{t({ one: '{count} selected', other: '{count} selected' }, { count: picked.size })}</span>
          <span className="pfb-inbox__bulk">
            {stages.length ? <Select aria-label={t('Move to a stage')} value="" options={[{ value: '', label: t('Move to…') }, ...placesToGo(stages, t)]} onChange={(value) => { if (value) void change(ids, moveTo(value, stages)).then(() => setPicked(new Set())) }} /> : (
              <>
                <button type="button" className="pfb-link" onClick={() => void change(ids, { status: 'done' }).then(() => setPicked(new Set()))}>{t('Mark as done')}</button>
                <button type="button" className="pfb-link" onClick={() => void change(ids, { status: 'new' }).then(() => setPicked(new Set()))}>{t('Mark as new')}</button>
              </>
            )}
            {canAssign && <Select aria-label={t('Assign to')} value="" options={[{ value: '', label: t('Assign to…') }, ...team, { value: 'none', label: t('Nobody') }]} onChange={(value) => { if (value) void change(ids, assign(value)).then(() => setPicked(new Set())) }} />}
            <button type="button" className="pfb-link" onClick={() => setDeleting(ids)}>{t('Delete')}</button>
          </span>
        </div>
      )}
      <div className={`pfb-inbox__body${current ? ' pfb-inbox__body--open' : ''}`}>
        {!ready ? !problem && <Waiting /> : docs.length ? (
          // Scrolls sideways, so it has to be reachable with the keyboard.
          <div className="pfb-table" tabIndex={0} role="region" aria-label={t('Responses')}>
            <table>
              <thead><tr>
                <th scope="col"><input type="checkbox" aria-label={t('Select all on this page')} checked={all} onChange={() => setPicked(all ? new Set() : new Set(docs.map(({ id }) => id)))} /></th>
                <th scope="col">{t('Sent')}</th>{first.map(headOf)}
                <th scope="col">{stages.length ? t('Stage') : t('Status')}</th>{assigned && <th scope="col">{t('Assigned to')}</th>}{paid && <th scope="col">{onlyTests ? t('Payment (test)') : t('Payment')}</th>}{limited && <th scope="col">{t('Place')}</th>}
                {others.map(headOf)}
              </tr></thead>
              <tbody>
                {docs.map((doc) => {
                  const answers = answersOf(doc)
                  const definition = definitionOf(versions, doc)
                  const asked = new Map(definition ? ops.listQuestions(definition).map(({ question }) => [question.id, question]) : [])
                  const cell = ({ question }: (typeof columns)[number]) => <td key={question.id}>{doc.withheld?.includes(question.id) ? <span style={{ color: 'var(--mut)' }}>{t('Restricted')}</span> : question.id in answers ? sayAnswer(asked.get(question.id) ?? question, answers[question.id], ops.typesFor(definition ?? versions[0]!.definition, types), t) : ''}</td>
                  return (
                    // A click anywhere opens it. The button inside does the same for the keyboard.
                    <tr key={doc.id} data-new={doc.status === 'new'} aria-current={doc.id === open || undefined} onClick={(event) => { if (!(event.target as HTMLElement).closest('input,button')) setOpen(doc.id) }}>
                      <td><input type="checkbox" aria-label={t('Select the response of {date}', { date: when(doc.createdAt, t) })} checked={picked.has(doc.id)} onChange={() => setPicked((old) => { const next = new Set(old); if (!next.delete(doc.id)) next.add(doc.id); return next })} /></td>
                      <td><button type="button" className="pfb-link" onClick={() => setOpen(doc.id)}>{when(doc.createdAt, t)}</button></td>
                      {first.map(cell)}
                      <td>{sayPlace(stages, doc, t)}</td>
                      {assigned && <td>{doc.assignee === undefined || doc.assignee === null ? '' : personOf(doc.assignee)}</td>}
                      {paid && <td className="pfb-paid"><PaymentCell response={doc} saysTest={!onlyTests} /></td>}
                      {limited && <td>{t(sayBooking(doc))}</td>}
                      {others.map(cell)}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : list && (
          <div className="pfb-empty"><h2>{status || search || booking || assignee || payment ? t('Nothing matches') : t('No responses yet')}</h2><p>{status || search || booking || assignee || payment ? t('Try another filter or search.') : t('They show up here as soon as someone sends the form.')}</p></div>
        )}
        {current && (
          <aside className="pfb-detail" aria-label={t('Response')}>
            <Detail
              key={current.id} form={form} response={current} definition={definitionOf(versions, current)} request={request} slugs={slugs} actions={actions} adminPage={adminPage}
              stages={stages} team={team} onAssign={(value) => void change([current.id], assign(value))} assignedTo={current.assignee === undefined || current.assignee === null ? '' : personOf(current.assignee)}
              onBook={limited ? (booking, over) => book(current.id, booking, over) : undefined} onReload={load}
              onChange={(changes) => change([current.id], changes)} onDelete={() => setDeleting([current.id])} onClose={() => setOpen(undefined)}
              onPrevious={at > 0 ? () => setOpen(docs[at - 1]!.id) : undefined} onNext={at < docs.length - 1 ? () => setOpen(docs[at + 1]!.id) : undefined}
            />
          </aside>
        )}
      </div>
      {list && list.totalPages > 1 && (
        <nav className="pfb-pages" aria-label={t('Pages of responses')}>
          <button type="button" className="pfb-button" disabled={number <= 1} onClick={() => { setNumber(number - 1); setPicked(new Set()) }}>{t('Newer')}</button>
          <span>{t('Page {number} of {total}', { number, total: list.totalPages })}</span>
          <button type="button" className="pfb-button" disabled={number >= list.totalPages} onClick={() => { setNumber(number + 1); setPicked(new Set()) }}>{t('Older')}</button>
        </nav>
      )}
      {deleting && <Confirm title={deleting.length === 1 ? t('Delete this response?') : t('Delete {count} responses?', { count: deleting.length })} action={t('Delete')} onClose={() => setDeleting(undefined)} onConfirm={() => void remove(deleting)}>{t('This can’t be undone.')}</Confirm>}
    </div>
  )
}

/** Why someone got no place. */
type Refused = 'full' | 'failed' | { denied: string }

/** While they still have to pay, the place is only kept for them. */
const sayBooking = ({ booking, payment }: Pick<Response_, 'booking' | 'payment'>) => ((booking ?? 'confirmed') === 'confirmed' && isOwed(payment) ? KEPT : BOOKINGS[booking ?? 'confirmed'])

function Detail({ form, response, definition, request, slugs, actions, adminPage, stages, team, assignedTo, onAssign, onBook, onReload, onChange, onDelete, onClose, onPrevious, onNext }: {
  form: Id; response: Response_; definition: FormDefinition | undefined; request: Request; slugs: BuilderSettings['slugs']; actions: BuilderSettings['actions']; adminPage: (path: string) => string
  stages: readonly Stage[]; team: readonly { value: string; label: string }[]; /** In words, empty for nobody. */ assignedTo: string; onAssign: (person: string) => void
  /** Only for forms that can be full. */
  onBook?: (booking: 'confirmed' | 'canceled', over: boolean) => Promise<Refused | undefined>
  onReload: () => Promise<void>
  onChange: (changes: Partial<Response_>) => Promise<boolean>; onDelete: () => void; onClose: () => void; onPrevious?: () => void; onNext?: () => void
}) {
  const t = useT()
  const extensions = useContext(AdminExtensions)
  const [note, setNote] = useState(response.note ?? '')
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [trying, setTrying] = useState<Id>()
  const [asking, setAsking] = useState<'cancel' | 'over'>()
  const [denied, setDenied] = useState('')
  const [busy, setBusy] = useState(false)
  const booking = response.booking ?? 'confirmed'
  const place = placeOf(response, stages)
  const options = placesToGo(stages, t)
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
    setDenied(typeof problem === 'object' ? problem.denied : '')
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
  const name = ({ followUp }: Delivery) => (followUp.type === 'email' ? ('question' in followUp.to ? t('Email to the visitor') : t('Email to {addresses}', { addresses: followUp.to.addresses.join(', ') })) : t.with(extensions.find(({ name }) => name === extensionOf(followUp.action))?.translations)(actions.find((action) => action.name === followUp.action)?.label ?? followUp.action))
  const locked = isRecord(response.answers) && typeof response.answers.encrypted === 'string'
  return (
    <div className="pfb-stack">
      <div className="pfb-panel__head">
        <h2 ref={heading} tabIndex={-1}>{when(response.createdAt, t)}</h2>
        <div className="pfb-panel__actions">
          <IconButton icon="up" label={t('Newer response')} disabled={!onPrevious} onClick={() => onPrevious?.()} />
          <IconButton icon="down" label={t('Older response')} disabled={!onNext} onClick={() => onNext?.()} />
          <IconButton icon="bin" label={t('Delete')} onClick={onDelete} />
          <IconButton icon="close" label={t('Close')} onClick={onClose} />
        </div>
      </div>
      {!stages.length && <Check label={t('Done')} checked={response.status === 'done'} onChange={(done) => void onChange({ status: done ? 'done' : 'new' })} />}
      {(stages.length > 0 || team.length > 0) && (
        <div className="pfb-work">
          {stages.length > 0 && <SelectRow label={t('Stage')} value={place} options={[...(options.some(({ value }) => value === place) ? [] : [{ value: place, label: sayPlace(stages, response, t) }]), ...options]} onChange={(value) => void onChange(moveTo(value, stages))} />}
          {team.length > 0 && <SelectRow label={t('Assigned to')} value={person} options={[{ value: '', label: t('Nobody') }, ...(person && !team.some(({ value }) => value === person) ? [{ value: person, label: assignedTo }] : []), ...team]} onChange={onAssign} />}
        </div>
      )}
      {onBook && (
        <div className="pfb-booking">
          <span>{t(sayBooking(response))}</span>
          {booking === 'confirmed' ? <button type="button" className="pfb-link" disabled={busy} onClick={() => setAsking('cancel')}>{t('Cancel the place')}</button> : <button type="button" className="pfb-link" disabled={busy} onClick={() => void book('confirmed')}>{t('Give a place')}</button>}
          {booking === 'waiting' && <button type="button" className="pfb-link" disabled={busy} onClick={() => setAsking('cancel')}>{t('Take off the list')}</button>}
          {denied && <p role="alert" className="pfb-problem">{denied}</p>}
        </div>
      )}
      <PaymentDetails response={response} request={request} path={`/${slugs.responses}/${response.id}/payment`} onChanged={async () => { await Promise.all([onReload(), load()]) }} />
      {asking === 'cancel' && <Confirm title={booking === 'waiting' ? t('Take them off the waiting list?') : t('Cancel this place?')} action={booking === 'waiting' ? t('Take off the list') : t('Cancel the place')} onClose={() => setAsking(undefined)} onConfirm={() => void book('canceled')}>{booking === 'waiting' ? '' : `${t('Someone else can have it then.')} `}{t('The answers stay, and nobody is told automatically.')}{isPaid(response.payment) ? ` ${t('This doesn’t give the money back. Refund it in Stripe.')}` : isOwed(response.payment) && booking === 'confirmed' ? ` ${t('They can’t pay for it anymore.')}` : ''}</Confirm>}
      {asking === 'over' && <Confirm title={t('It’s full. Give them a place anyway?')} action={t('Give a place anyway')} onClose={() => setAsking(undefined)} onConfirm={() => void book('confirmed', true)}>{t('There will be more people than places.')}</Confirm>}
      {locked ? <p className="pfb-problem">{t('These answers can’t be read with the current key.')}</p> : definition && <AnswerList definition={definition} answers={answersOf(response)} withheld={response.withheld ?? []} files={request.url(`/${slugs.files}`)} />}
      {deliveries.length > 0 && (
        <div>
          <h3>{t('What happened next')}</h3>
          {deliveries.map((delivery) => (
            <div key={delivery.id} className="pfb-log">
              <div className="pfb-log__top"><span>{name(delivery)}</span><span>{{ sent: t('Done'), sending: t('Working on it'), waiting: delivery.attempts ? t('Trying again') : t('Waiting'), failed: t('Didn’t work') }[delivery.status]}</span></div>
              {delivery.status !== 'sent' && delivery.error && <p>{t.message(delivery.error)}</p>}
              {delivery.record && <p><a href={adminPage(`/collections/${delivery.record.collection}/${delivery.record.id}`)}>{t('Open the record')}</a></p>}
              {delivery.status !== 'sent' && delivery.status !== 'sending' && (delivery.attempts > 0 || delivery.status === 'failed') && <button type="button" className="pfb-link" disabled={trying === delivery.id} onClick={() => void retry(delivery.id)}>{trying === delivery.id ? t('Trying…') : t('Try again now')}</button>}
            </div>
          ))}
        </div>
      )}
      {definition && extensions.map(({ name, label, panels, translations }) => panels?.response && (
        <PanelBoundary key={name} label={t.with(translations)(label)} translations={translations}>
          <panels.response form={form} response={{ id: response.id, status: response.status, stage: response.stage, createdAt: response.createdAt, locale: response.locale, answers: answersOf(response), withheld: response.withheld ?? [] }} definition={definition} request={request} adminURL={adminPage} />
        </PanelBoundary>
      ))}
      <div onBlur={() => unsaved.current()}><TextRow label={t('Note')} lines={3} value={note} placeholder={t('Only your team sees this')} onChange={setNote} /></div>
    </div>
  )
}

/** Readable answers on the page of a single response. */
export const AnswersField = ({ path }: { path: string }) => <AdminLanguage><AnswersOf path={path} /></AdminLanguage>
function AnswersOf({ path }: { path: string }) {
  const t = useT()
  const { value } = useField<Answers | { encrypted: string }>({ path })
  const version = useFormFields(([fields]) => fields?.version?.value) as Id | { id: Id } | undefined
  const withheld = useFormFields(([fields]) => fields?.withheld?.value) as string[] | undefined
  const chosen = useFormFields(([fields]) => fields?.chosen?.value)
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
      {definition && value && (typeof (value as { encrypted?: unknown }).encrypted === 'string' ? <p className="pfb-problem">{t('These answers can’t be read with the current key.')}</p> : <AnswerList definition={withChosen(definition, chosen)} answers={value as Answers} withheld={Array.isArray(withheld) ? withheld : []} files={request.url(`/${settings?.slugs.files}`)} />)}
    </div>
  )
}
