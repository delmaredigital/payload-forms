'use client'

import { SetStepNav, useDocumentInfo } from '@payloadcms/ui'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { AdminLanguage } from './AdminLanguage.js'
import { labelOf, questionsOf, useSettings, useTypes, type Version } from './Responses.js'
import type { Request } from './request.js'
import { useTitle } from './useTitle.js'
import { plain, sayAnswer } from '../builder/meta.js'
import * as ops from '../builder/ops.js'
import { builderStyles } from '../builder/styles.js'
import { mark, useT, type Translate } from '../builder/translate.js'
import { Segments, Waiting } from '../builder/ui.js'
import { type Choice, type FormDefinition, type Question, type QuestionTypes } from '../core/index.js'
import type { Insights } from '../server/insights.js'
import type { BuilderSettings } from '../server/options.js'
import type { QuestionSummary } from '../server/summary.js'

type Id = number | string

const PERIODS = [{ value: '7', label: mark('7 days') }, { value: '30', label: mark('30 days') }, { value: '90', label: mark('90 days') }, { value: '365', label: mark('12 months') }]
/** More choices than this are sorted, and only the top ones show at first. */
const MANY = 12
const TOP = 10
/** Numbers and dates as people write them in the language of the screen. */
const wording = ({ locale }: Translate) => {
  const whole = (share: number) => (Math.round(share) / 100).toLocaleString(locale, { style: 'percent' })
  return {
    number: (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 }),
    // The days are those of the server, so nobody's time zone may move them.
    date: (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' }),
    percent: (part: number, all: number) => {
      const share = all ? (part / all) * 100 : 0
      // Rounding must not turn a few into nobody, or nearly all into everyone.
      return share > 0 && share < 1 ? `<${whole(1)}` : share > 99 && share < 100 ? `>${whole(99)}` : whole(share)
    },
  }
}

/** How many open, start and send one form, as a tab of the form. */
export const FormInsights = () => <AdminLanguage><InsightsTab /></AdminLanguage>
function InsightsTab() {
  const t = useT()
  const { id, collectionSlug } = useDocumentInfo()
  const { title } = useTitle()
  const { settings, request } = useSettings(collectionSlug)
  if (id === undefined || !settings) return null
  return (
    <>
      <SetStepNav nav={[{ label: t('Forms'), url: `/collections/${collectionSlug}` }, { label: title || t('Untitled form'), url: `/collections/${collectionSlug}/${id}` }, { label: t('Insights') }]} />
      <InsightsView form={id} slugs={settings.slugs} request={request} />
    </>
  )
}

export function InsightsView({ form, slugs, request }: { form: Id; slugs: BuilderSettings['slugs']; request: Request }) {
  const t = useT()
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
      if (!numbers.ok || !words.ok) return setProblem((failed && !failed.ok && failed.message && t.message(failed.message)) || t('The insights couldn’t be loaded. Try again.'))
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
        <Segments label={t('Period')} value={days} options={PERIODS.map(({ value, label }) => ({ value, label: t(label) }))} onChange={setDays} />
        <span role="status" className="pfb-status">{loading ? t('Loading…') : insights && !problem ? t('Since {date}', { date: wording(t).date(insights.from) }) : ''}</span>
      </div>
      {problem && <p role="alert" className="pfb-note pfb-note--bad"><span>{problem}</span><button type="button" className="pfb-link" onClick={() => setTurn(turn + 1)}>{t('Try again')}</button></p>}
      {!(insights && versions) && !problem && <div className="pfb-insights">{[0, 1].map((card) => <div key={card} className="pfb-insight"><Waiting rows={3} /></div>)}</div>}
      {insights && versions && !problem && (!newest || nothing ? (
        <div className="pfb-inbox__body"><div className="pfb-empty">
          {!newest ? <><h2>{t('This form isn’t published yet')}</h2><p>{t('Publish it and share it. Then you see here how many people open and send it.')}</p></>
            : insights.visits.from || days !== '365' ? <><h2>{t('Nobody opened the form in this time')}</h2><p>{days === '365' ? t('Share its link, or put it on a page people visit.') : t('Choose a longer period, or share the form with more people.')}</p></>
              : <><h2>{t('No visits yet')}</h2><p>{t('Share the form’s link, or put it on a page people visit.')}</p></>}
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
  const { number, percent } = wording(useT())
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

function Part({ count, of }: { count: number; of: number }) {
  const t = useT()
  const { number, percent } = wording(t)
  return t.rich('{part} of {total} · {percent}', { part: <strong key="part">{number(count)}</strong>, total: number(of), percent: percent(count, of) })
}

function Card({ title, level: Title = 'h2', hint, children }: { title: string; level?: 'h2' | 'h3'; hint?: ReactNode; children?: ReactNode }) {
  const id = useId()
  return <section className="pfb-insight" aria-labelledby={id}><Title id={id}>{title}</Title>{hint && <p className="pfb-hint">{hint}</p>}{children}</section>
}

function Visits({ visits: { from, opened, started, sent, deleted, before }, from: first, partial }: Insights) {
  const t = useT()
  const notes = [
    from !== first && before > 0 && `${from ? t('Visits are counted since {date}.', { date: wording(t).date(from) }) : t('No visits were counted yet.')} ${t({ one: '{count} response from before is only in the answers below.', other: '{count} responses from before are only in the answers below.' }, { count: before })}`,
    deleted > 0 && t({ one: '{count} more response was sent and deleted since. It isn’t counted here.', other: '{count} more responses were sent and deleted since. They aren’t counted here.' }, { count: deleted }),
    partial && t('You can open only some of the responses, so more were sent than you see here.'),
    !partial && sent > opened && t('More were sent than opened, because some browsers block the counting.'),
  ].filter((note) => typeof note === 'string')
  return (
    <Card title={t('Visits')} hint={t('Out of everyone who opened the form.')}>
      <Bars longest={Math.max(opened, started, sent)} bars={[{ key: 'opened', label: t('Opened'), count: opened }, { key: 'started', label: t('Started'), count: started, of: opened }, { key: 'sent', label: t('Sent'), count: sent, of: opened }]} />
      {notes.map((note) => <p key={note} className="pfb-insight__note">{note}</p>)}
    </Card>
  )
}

function Pages({ pages: { since, list }, withheld, definition }: Insights & { definition: FormDefinition }) {
  const t = useT()
  const shown = [...(definition.welcome ? [{ id: 'welcome', label: t('Welcome page'), sometimes: false }] : []), ...definition.pages.map(({ id, title, showWhen }, index) => ({ id, label: plain(title) ? t('Page {number}: {title}', { number: index + 1, title: plain(title) }) : t('Page {number}', { number: index + 1 }), sometimes: Boolean(showWhen) }))]
  // With a single page, everyone stops there.
  if (shown.length < 2) return null
  const worst = Math.max(...list.map(({ stopped }) => stopped))
  return (
    <Card title={t('Where people stop')} hint={t('Out of everyone who got to a page, how many left there without sending the form.')}>
      <Bars bars={shown.map(({ id, label, sometimes }) => {
        const { reached, stopped, merged } = list.find((page) => page.id === id) ?? { reached: 0, stopped: 0 }
        if (withheld.pages.includes(id)) return { key: id, label, count: 0, text: t('Restricted'), note: t('Who gets here depends on a restricted answer.') }
        return {
          key: id, label, count: stopped, of: reached,
          text: reached ? <Part count={stopped} of={reached} /> : t('Nobody got here'),
          note: [stopped > 0 && stopped === worst && list.length > 1 && t('Most people stop here.'), merged && t('Includes restricted pages further on.'), sometimes && t('Only shown for some answers.')].filter(Boolean).join(' ') || undefined,
        }
      })} />
      {since && <p className="pfb-insight__note">{t('The form got other pages on {date}. Only visits since then are counted here.', { date: wording(t).date(since) })}</p>}
    </Card>
  )
}

function Answers({ answers: { total, read, unreadable, questions }, withheld, versions, types }: Insights & { versions: readonly Version[]; types: QuestionTypes }) {
  const t = useT()
  const all = useMemo(() => questionsOf(versions, types), [versions, types])
  const found = new Map(questions.map((question) => [question.id, question]))
  if (!total) return <div className="pfb-insights__wide pfb-empty"><h2>{t('No answers in this time')}</h2><p>{t('They show up here as soon as someone sends the form.')}</p></div>
  /** Nothing to add up, only how many answered. What people wrote is under Responses. */
  const written = all.flatMap(({ question, removed }) => {
    const summary = found.get(question.id)
    if (!summary?.asked || (removed && !summary.answered) || summary.picks || summary.numbers || summary.dates || withheld.questions.includes(question.id)) return []
    const label = labelOf(question, t)
    return [{ key: question.id, label: removed ? t('{name} (removed)', { name: label }) : label, count: summary.answered, of: summary.asked, text: <Part count={summary.answered} of={summary.asked} /> }]
  })
  return (
    <>
      <div className="pfb-insights__wide pfb-insights__head">
        <h2>{t('Answers')}</h2>
        <p className="pfb-hint">{read < total ? t('From the newest {read} of {total} responses.', { read, total }) : t({ one: 'From {count} response.', other: 'From {count} responses.' }, { count: total })}{unreadable > 0 && ` ${t({ one: '{count} response can’t be read with the current key.', other: '{count} responses can’t be read with the current key.' }, { count: unreadable })}`}</p>
      </div>
      {written.length > 0 && <Card level="h3" title={t('Answered')}><Bars bars={written} /></Card>}
      {all.map(({ question, removed }) => {
        const summary = found.get(question.id)
        if (written.some(({ key }) => key === question.id)) return null
        // Nobody misses what was taken out of the form long ago.
        if (removed && !summary?.answered) return null
        const label = labelOf(question, t)
        const title = removed ? t('{name} (removed)', { name: label }) : label
        if (withheld.questions.includes(question.id)) return <Card key={question.id} level="h3" title={title} hint={question.restricted ? t('Restricted. You can’t see what people answered.') : t('Restricted. The numbers would give away something about a restricted answer.')} />
        if (!summary?.asked) return <Card key={question.id} level="h3" title={title} hint={t('No responses to this question yet.')} />
        return <Answer key={question.id} title={title} question={question} summary={summary} versions={versions} types={types} />
      })}
    </>
  )
}

function Answer({ title, question, summary: { asked, answered, picks, labels = {}, numbers, dates }, versions, types }: { title: string; question: Question; summary: QuestionSummary; versions: readonly Version[]; types: QuestionTypes }) {
  const t = useT()
  const all = ops.typesFor(versions[0]!.definition, types)
  const type = all.get(question.type)
  const { number, date } = wording(t)
  const text = (value: unknown) => sayAnswer(question, value, all, t)
  return (
    <Card level="h3" title={title} hint={[t('{answered} of {asked} answered.', { answered, asked }), ...(type?.kind === 'choices' ? [t('People could pick several.')] : [])].join(' ')}>
      {picks && answered > 0 && <Choices bars={type?.kind === 'boolean' ? booleanBars(picks, answered, t) : choiceBars(question, picks, answered, versions, t, (value) => plain(Object.hasOwn(labels, value) ? labels[value] : undefined) || text(type?.kind === 'choices' ? [value] : value))} />}
      {numbers && <Numbers numbers={numbers} answered={answered} question={question} name={(value) => (question.type === 'number' || question.type === 'rating' ? number(value) : text(value))} />}
      {dates && <Facts facts={[[t('Earliest'), question.type === 'date' ? date(dates.first) : text(dates.first)], [t('Latest'), question.type === 'date' ? date(dates.last) : text(dates.last)]]} />}
    </Card>
  )
}

const Facts = ({ facts }: { facts: [string, string][] }) => <dl className="pfb-facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>

function booleanBars(picks: NonNullable<QuestionSummary['picks']>, of: number, t: Translate): Bar[] {
  const counts = new Map(picks)
  return ([['true', t('Checked')], ['false', t('Not checked')]] as const).map(([key, label]) => ({ key, label, count: counts.get(key) ?? 0, of }))
}

/** The choices in the order of the form, in the newest words there are for each. */
function choiceBars(question: Question, picks: NonNullable<QuestionSummary['picks']>, of: number, versions: readonly Version[], t: Translate, text: (value: string) => string): Bar[] {
  const counts = new Map(picks)
  const choicesOf = (question?: Question) => (Array.isArray(question?.settings?.choices) ? question.settings.choices as Choice[] : [])
  const now = choicesOf(question)
  const known = new Set(now.map(({ id }) => id))
  const before = new Map([...versions].reverse().flatMap(({ definition }) => choicesOf(ops.findQuestion(definition, question.id)?.question)).map(({ id, label }) => [id, plain(label)]))
  return [
    ...now.map(({ id, label }) => ({ key: id, label: plain(label) || id, count: counts.get(id) ?? 0, of })),
    ...picks.filter(([id]) => !known.has(id)).map(([id, count]) => ({ key: id, label: before.has(id) ? t('{name} (removed)', { name: before.get(id) || id }) : text(id), count, of })),
  ]
}

function Choices({ bars }: { bars: readonly Bar[] }) {
  const t = useT()
  const [all, setAll] = useState(false)
  if (bars.length <= MANY) return <Bars bars={bars} />
  const sorted = [...bars].sort((a, b) => b.count - a.count)
  return (
    <>
      <Bars bars={all ? sorted : sorted.slice(0, TOP)} />
      <button type="button" className="pfb-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('Show only the top {count}', { count: TOP }) : t('Show all {count}', { count: bars.length })}</button>
    </>
  )
}

function Numbers({ numbers: { average, median, low, high, bars }, answered: of, question, name }: { numbers: NonNullable<QuestionSummary['numbers']>; answered: number; question: Question; name: (value: number) => string }) {
  const t = useT()
  const { number } = wording(t)
  // The scale can have had more steps before.
  const rating = question.type === 'rating' ? Math.min(10, Math.max((question.settings?.max as number | undefined) ?? 5, high)) : 0
  const shown = [
    // All of a rating's steps, because one that nobody picked says something too.
    ...Array.from({ length: rating }, (_, index) => index + 1).filter((step) => !bars.some(({ from }) => from === step)).map((step) => ({ from: step, to: step, count: 0 })),
    ...bars,
  ].sort((a, b) => a.from - b.from)
  const span = ({ from, to }: (typeof bars)[number]) => {
    if (from === to) return name(from)
    if (question.settings?.integer !== true) return t('{from} to under {to}', { from: name(from), to: name(to) })
    return to - from === 1 ? name(from) : t('{from} to {to}', { from: name(from), to: name(to - 1) })
  }
  return (
    <>
      <Facts facts={rating ? [[t('Average'), t('{value} of {max}', { value: number(average), max: rating })]] : [[t('Average'), number(average)], [t('Median'), number(median)], [t('Lowest'), name(low)], [t('Highest'), name(high)]]} />
      <Bars bars={shown.map((bar) => ({ key: String(bar.from), label: span(bar), count: bar.count, of }))} />
    </>
  )
}
