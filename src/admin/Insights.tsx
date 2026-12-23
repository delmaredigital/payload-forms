'use client'

import { SetStepNav, useDocumentInfo } from '@payloadcms/ui'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { labelOf, questionsOf, useSettings, useTypes, type Version } from './Responses.js'
import type { Request } from './request.js'
import { plain } from '../builder/meta.js'
import * as ops from '../builder/ops.js'
import { builderStyles } from '../builder/styles.js'
import { Segments } from '../builder/ui.js'
import { formatAnswer, type Choice, type FormDefinition, type Question, type QuestionTypes } from '../core/index.js'
import type { Insights } from '../server/insights.js'
import type { BuilderSettings } from '../server/options.js'
import type { QuestionSummary } from '../server/summary.js'

type Id = number | string

const PERIODS = [{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '365', label: '12 months' }]
/** More choices than this are sorted, and only the top ones show at first. */
const MANY = 12
const TOP = 10
const number = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 })
const count = (value: number, one: string, more = `${one}s`) => `${number(value)} ${value === 1 ? one : more}`
// The days are those of the server, so nobody's time zone may move them.
const date = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const percent = (part: number, whole: number) => {
  const share = whole ? (part / whole) * 100 : 0
  // Rounding must not turn a few into nobody, or nearly all into everyone.
  return share > 0 && share < 1 ? '<1%' : share > 99 && share < 100 ? '>99%' : `${Math.round(share)}%`
}

/** How many open, start and send one form, as a tab of the form. */
export function FormInsights() {
  const { id, collectionSlug, title } = useDocumentInfo()
  const { settings, request } = useSettings(collectionSlug)
  if (id === undefined || !settings) return null
  return (
    <>
      <SetStepNav nav={[{ label: 'Forms', url: `/collections/${collectionSlug}` }, { label: title || 'Untitled form', url: `/collections/${collectionSlug}/${id}` }, { label: 'Insights' }]} />
      <InsightsView form={id} slugs={settings.slugs} request={request} />
    </>
  )
}

export function InsightsView({ form, slugs, request }: { form: Id; slugs: BuilderSettings['slugs']; request: Request }) {
  const [days, setDays] = useState('30')
  const [insights, setInsights] = useState<Insights>()
  const [versions, setVersions] = useState<Version[]>()
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(true)
  const [turn, setTurn] = useState(0)
  const latest = useRef(0)
  const types = useTypes()

  useEffect(() => {
    const mine = ++latest.current
    setLoading(true)
    const where = new URLSearchParams({ depth: '0', pagination: 'false', sort: '-number', 'where[form][equals]': String(form) })
    void Promise.all([request<Insights>(`/${slugs.forms}/${form}/insights?days=${days}`), request<{ docs: Version[] }>(`/${slugs.versions}?${where}`)]).then(([numbers, words]) => {
      // A slower answer for another period must not replace this one.
      if (mine !== latest.current) return
      setLoading(false)
      const failed = [numbers, words].find((result) => !result.ok)
      if (!numbers.ok || !words.ok) return setProblem((failed && !failed.ok && failed.message) || 'The insights couldn’t be loaded. Try again.')
      setProblem('')
      setInsights(numbers.data)
      setVersions(words.data.docs)
    })
  }, [request, slugs, form, days, turn])

  const newest = versions?.[0]
  const nothing = insights && !insights.visits.opened && !insights.visits.started && !insights.answers.total
  return (
    <div className="pfb pfb-inbox" aria-busy={loading}>
      <style href="payload-forms-builder" precedence="medium">{builderStyles}</style>
      <div className="pfb-inbox__bar">
        <Segments label="Period" value={days} options={PERIODS} onChange={setDays} />
        <span role="status" className="pfb-status">{loading ? 'Loading…' : insights && !problem ? `Since ${date(insights.from)}` : ''}</span>
      </div>
      {problem && <p role="alert" className="pfb-note pfb-note--bad"><span>{problem}</span><button type="button" className="pfb-link" onClick={() => setTurn(turn + 1)}>Try again</button></p>}
      {insights && versions && !problem && (!newest || nothing ? (
        <div className="pfb-inbox__body"><div className="pfb-empty">
          {!newest ? <><h2>This form isn’t published yet</h2><p>Publish it and share it. Then you see here how many people open and send it.</p></>
            : insights.visits.from || days !== '365' ? <><h2>Nobody opened the form in this time</h2><p>{days === '365' ? 'Share its link, or put it on a page people visit.' : 'Choose a longer period, or share the form with more people.'}</p></>
              : <><h2>No visits yet</h2><p>Share the form’s link, or put it on a page people visit.</p></>}
        </div></div>
      ) : (
        <div className="pfb-insights">
          <Visits {...insights} />
          <Pages {...insights} definition={newest.definition} />
          <Answers {...insights} versions={versions} types={types} />
        </div>
      ))}
    </div>
  )
}

interface Bar { key: string; label: string; count: number; /** What the count is a part of. */ of?: number; text?: ReactNode; note?: string }
/** Every number is there as text. The bars only repeat it. */
function Bars({ bars, longest }: { bars: readonly Bar[]; /** Bars are as long as their share of this. Default: the one that is given with each. */ longest?: number }) {
  return (
    <ul className="pfb-bars">
      {bars.map(({ key, label, count, of, text, note }) => {
        const whole = longest ?? of ?? 0
        return (
          <li key={key}>
            <div className="pfb-bars__text">
              <span className="pfb-bars__label">{label}</span>
              <span className="pfb-bars__count">{text ?? <><strong>{number(count)}</strong>{of !== undefined && of >= count && of > 0 && ` · ${percent(count, of)}`}</>}</span>
            </div>
            {whole > 0 && <span aria-hidden="true" className="pfb-bars__track"><span style={{ width: `${Math.min(100, (count / whole) * 100)}%` }} /></span>}
            {note && <span className="pfb-bars__note">{note}</span>}
          </li>
        )
      })}
    </ul>
  )
}

const Part = ({ count, of }: { count: number; of: number }) => <><strong>{number(count)}</strong> of {number(of)} · {percent(count, of)}</>

function Card({ title, level: Title = 'h2', hint, children }: { title: string; level?: 'h2' | 'h3'; hint?: ReactNode; children?: ReactNode }) {
  const id = useId()
  return <section className="pfb-insight" aria-labelledby={id}><Title id={id}>{title}</Title>{hint && <p className="pfb-hint">{hint}</p>}{children}</section>
}

function Visits({ visits: { from, opened, started, sent, deleted, before }, from: first, partial }: Insights) {
  const notes = [
    from !== first && before > 0 && `${from ? `Visits are counted since ${date(from)}.` : 'No visits were counted yet.'} ${count(before, 'response')} from before ${before === 1 ? 'is' : 'are'} only in the answers below.`,
    deleted > 0 && `${count(deleted, 'more response was', 'more responses were')} sent and deleted since. ${deleted === 1 ? 'It isn’t' : 'They aren’t'} counted here.`,
    partial && 'You can open only some of the responses, so more were sent than you see here.',
    !partial && sent > opened && 'More were sent than opened, because some browsers block the counting.',
  ].filter((note) => typeof note === 'string')
  return (
    <Card title="Visits" hint="Out of everyone who opened the form.">
      <Bars longest={Math.max(opened, started, sent)} bars={[{ key: 'opened', label: 'Opened', count: opened }, { key: 'started', label: 'Started', count: started, of: opened }, { key: 'sent', label: 'Sent', count: sent, of: opened }]} />
      {notes.map((note) => <p key={note} className="pfb-insight__note">{note}</p>)}
    </Card>
  )
}

function Pages({ pages: { since, list }, withheld, definition }: Insights & { definition: FormDefinition }) {
  const shown = [...(definition.welcome ? [{ id: 'welcome', label: 'Welcome page', sometimes: false }] : []), ...definition.pages.map(({ id, title, showWhen }, index) => ({ id, label: [`Page ${index + 1}`, plain(title)].filter(Boolean).join(': '), sometimes: Boolean(showWhen) }))]
  // With a single page, everyone stops there.
  if (shown.length < 2) return null
  const worst = Math.max(...list.map(({ stopped }) => stopped))
  return (
    <Card title="Where people stop" hint="Out of everyone who got to a page, how many left there without sending the form.">
      <Bars bars={shown.map(({ id, label, sometimes }) => {
        const { reached, stopped, merged } = list.find((page) => page.id === id) ?? { reached: 0, stopped: 0 }
        if (withheld.pages.includes(id)) return { key: id, label, count: 0, text: 'Restricted', note: 'Who gets here depends on a restricted answer.' }
        return {
          key: id, label, count: stopped, of: reached,
          text: reached ? <Part count={stopped} of={reached} /> : 'Nobody got here',
          note: [stopped > 0 && stopped === worst && list.length > 1 && 'Most people stop here.', merged && 'Includes restricted pages further on.', sometimes && 'Only shown for some answers.'].filter(Boolean).join(' ') || undefined,
        }
      })} />
      {since && <p className="pfb-insight__note">The form got other pages on {date(since)}. Only visits since then are counted here.</p>}
    </Card>
  )
}

function Answers({ answers: { total, read, unreadable, questions }, withheld, versions, types }: Insights & { versions: readonly Version[]; types: QuestionTypes }) {
  const all = useMemo(() => questionsOf(versions, types), [versions, types])
  const found = new Map(questions.map((question) => [question.id, question]))
  if (!total) return <div className="pfb-insights__wide pfb-empty"><h2>No answers in this time</h2><p>They show up here as soon as someone sends the form.</p></div>
  return (
    <>
      <div className="pfb-insights__wide pfb-insights__head">
        <h2>Answers</h2>
        <p className="pfb-hint">{read < total ? `From the newest ${number(read)} of ${number(total)} responses.` : `From ${count(total, 'response')}.`}{unreadable > 0 && ` ${count(unreadable, 'response')} can’t be read with the current key.`}</p>
      </div>
      {all.map(({ question, removed }) => {
        const summary = found.get(question.id)
        // Nobody misses what was taken out of the form long ago.
        if (removed && !summary?.answered) return null
        const title = `${labelOf(question)}${removed ? ' (removed)' : ''}`
        if (withheld.questions.includes(question.id)) return <Card key={question.id} level="h3" title={title} hint={question.restricted ? 'Restricted. You can’t see what people answered.' : 'Restricted. The numbers would give away something about a restricted answer.'} />
        if (!summary?.asked) return <Card key={question.id} level="h3" title={title} hint="No responses to this question yet." />
        return <Answer key={question.id} title={title} question={question} summary={summary} versions={versions} types={types} />
      })}
    </>
  )
}

function Answer({ title, question, summary: { asked, answered, picks, numbers, dates }, versions, types }: { title: string; question: Question; summary: QuestionSummary; versions: readonly Version[]; types: QuestionTypes }) {
  const type = ops.typesFor(versions[0]!.definition, types).get(question.type)
  const text = (value: unknown) => formatAnswer(type, value, question.settings)
  const several = type?.kind === 'choices' ? ' People could pick several.' : ''
  // Nothing to add up. What people wrote is under Responses.
  if (!picks && !numbers && !dates) return <Card level="h3" title={title}><Bars bars={[{ key: 'answered', label: 'Answered', count: answered, of: asked, text: <Part count={answered} of={asked} /> }]} /></Card>
  return (
    <Card level="h3" title={title} hint={`${number(answered)} of ${number(asked)} answered.${several}`}>
      {picks && answered > 0 && <Choices bars={type?.kind === 'boolean' ? booleanBars(picks, answered) : choiceBars(question, picks, answered, versions, (value) => text(type?.kind === 'choices' ? [value] : value))} />}
      {numbers && <Numbers numbers={numbers} answered={answered} question={question} name={(value) => (question.type === 'number' || question.type === 'rating' ? number(value) : text(value))} />}
      {dates && <Facts facts={[['Earliest', question.type === 'date' ? date(dates.first) : text(dates.first)], ['Latest', question.type === 'date' ? date(dates.last) : text(dates.last)]]} />}
    </Card>
  )
}

const Facts = ({ facts }: { facts: [string, string][] }) => <dl className="pfb-facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>

function booleanBars(picks: NonNullable<QuestionSummary['picks']>, of: number): Bar[] {
  const counts = new Map(picks)
  return [['true', 'Checked'], ['false', 'Not checked']].map(([key, label]) => ({ key: key!, label: label!, count: counts.get(key!) ?? 0, of }))
}

/** The choices in the order of the form, in the newest words there are for each. */
function choiceBars(question: Question, picks: NonNullable<QuestionSummary['picks']>, of: number, versions: readonly Version[], text: (value: string) => string): Bar[] {
  const counts = new Map(picks)
  const choicesOf = (question?: Question) => (Array.isArray(question?.settings?.choices) ? question.settings.choices as Choice[] : [])
  const now = choicesOf(question)
  const known = new Set(now.map(({ id }) => id))
  const before = new Map([...versions].reverse().flatMap(({ definition }) => choicesOf(ops.findQuestion(definition, question.id)?.question)).map(({ id, label }) => [id, plain(label)]))
  return [
    ...now.map(({ id, label }) => ({ key: id, label: plain(label) || id, count: counts.get(id) ?? 0, of })),
    ...picks.filter(([id]) => !known.has(id)).map(([id, count]) => ({ key: id, label: before.has(id) ? `${before.get(id) || id} (removed)` : text(id), count, of })),
  ]
}

function Choices({ bars }: { bars: readonly Bar[] }) {
  const [all, setAll] = useState(false)
  if (bars.length <= MANY) return <Bars bars={bars} />
  const sorted = [...bars].sort((a, b) => b.count - a.count)
  return (
    <>
      <Bars bars={all ? sorted : sorted.slice(0, TOP)} />
      <button type="button" className="pfb-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? `Show only the top ${TOP}` : `Show all ${bars.length}`}</button>
    </>
  )
}

function Numbers({ numbers: { average, median, low, high, bars }, answered: of, question, name }: { numbers: NonNullable<QuestionSummary['numbers']>; answered: number; question: Question; name: (value: number) => string }) {
  // The scale can have had more steps before.
  const rating = question.type === 'rating' ? Math.min(10, Math.max((question.settings?.max as number | undefined) ?? 5, high)) : 0
  const shown = [
    // All of a rating's steps, because one that nobody picked says something too.
    ...Array.from({ length: rating }, (_, index) => index + 1).filter((step) => !bars.some(({ from }) => from === step)).map((step) => ({ from: step, to: step, count: 0 })),
    ...bars,
  ].sort((a, b) => a.from - b.from)
  const span = ({ from, to }: (typeof bars)[number]) => {
    if (from === to) return name(from)
    if (question.settings?.integer !== true) return `${name(from)} to under ${name(to)}`
    return to - from === 1 ? name(from) : `${name(from)} to ${name(to - 1)}`
  }
  return (
    <>
      <Facts facts={rating ? [['Average', `${number(average)} of ${rating}`]] : [['Average', number(average)], ['Median', number(median)], ['Lowest', name(low)], ['Highest', name(high)]]} />
      <Bars bars={shown.map((bar) => ({ key: String(bar.from), label: span(bar), count: bar.count, of }))} />
    </>
  )
}
