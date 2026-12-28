import { createHmac } from 'node:crypto'
import type { Endpoint, Payload, PayloadRequest, Where } from 'payload'
import { LIMITS, type FormDefinition } from '../core/index.js'
import { isRecord, stableStringify } from '../core/util.js'
import { likeForm, mayReadLike } from './access.js'
import { addCounts, dayOf, isCounted, type CountDoc, type Counted } from './counts.js'
import { isEncrypted } from './encrypt.js'
import { readJson, reply } from './http.js'
import { findLive, toId, type VersionDoc } from './live.js'
import { safeMessage } from './log.js'
import type { FormInfo, FormsContext } from './options.js'
import { ask } from './payloads.js'
import { createMemoryStore, type RateLimitStore } from './rateLimit.js'
import { ACCEPTED } from './responses.js'
import { restrictedIn, revealing, seesRestrictedOn } from './restricted.js'
import { createSummary, type QuestionSummary } from './summary.js'

type Id = number | string

/** What the Insights tab shows. The wording of pages and questions comes from the form's versions. */
export interface Insights {
  /** The first day, such as `2026-12-01`. Days start at midnight UTC. */
  from: string
  visits: {
    /** Later than the first day when counting only began then. Empty when nothing was ever counted. */
    from: string | null
    opened: number
    started: number
    /** Responses that are there now, sent since `from`. */
    sent: number
    /** Sent since then too, and deleted. */
    deleted: number
    /** Responses from before counting began. */
    before: number
  }
  pages: {
    /** Since when the form has these pages, if older visits had others. */
    since: string | null
    /** `merged`: `stopped` also has those who stopped on a withheld page further on. */
    list: { id: string; reached: number; stopped: number; merged?: true }[]
  }
  answers: {
    total: number
    /** Fewer than `total` when there are too many to read. Then these are the newest. */
    read: number
    /** Encrypted with another key. */
    unreadable: number
    questions: QuestionSummary[]
  }
  /** Pages and questions this user can't see numbers for, because those would tell something about restricted answers. */
  withheld: { pages: string[]; questions: string[] }
  /** This user may read only some of the responses. */
  partial: boolean
}

const PERIODS = [7, 30, 90, 365]
/** Responses read at once, and in total. */
const BATCH = 500
const MOST = 5000

interface Shared {
  limit?: { max: number; windowSeconds: number; store: RateLimitStore; visitor: (req: PayloadRequest) => string | undefined }
  mayRespond: (args: { req: PayloadRequest; form: FormInfo }) => boolean | Promise<boolean>
  usableVersion: (req: PayloadRequest, form: Id, latest: VersionDoc, number: number) => Promise<VersionDoc | undefined>
}

export function createInsightsEndpoints(context: FormsContext, { limit, mayRespond, usableVersion }: Shared): Endpoint[] {
  const { slugs, types, options } = context
  // Memory for its own visitors: many who only look must not push out those the limit for sending is there for.
  const store = (options.submissions?.rateLimit || undefined)?.store ?? createMemoryStore()

  /** Takes how far a visitor got. The browser doesn't wait for the answer. */
  const progress: Endpoint = {
    path: '/:id/progress', method: 'post',
    handler: async (req) => {
      const { payload } = req
      const no = (status: number) => reply(req, { ok: false }, status)
      // Payload reads options from here. Those are not for visitors.
      req.query = {}
      // As for sending: a type that other sites can't send without asking.
      if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return no(400)
      const id = toId(context, payload, req.routeParams?.id)
      if (id === undefined) return no(404)
      const visitor = limit?.visitor(req)
      // Nobody needs the address itself, not even in a store of the site.
      const hits = limit && visitor ? await store.hit(`${id}:progress:${createHmac('sha256', payload.secret).update(visitor).digest('base64url')}`, limit.windowSeconds * 1000) : 0
      // As many visits as responses. Each says something once per page, for the welcome page and when someone starts.
      const tooMany = (pages: number) => limit !== undefined && hits > limit.max * (pages + 2)
      if (tooMany(LIMITS.pages)) return no(429)
      const body = await readJson(req, 1000)
      if (!isRecord(body) || !Number.isSafeInteger(body.version)) return no(400)

      const live = await findLive(context, payload, id, req)
      if (!live || !isCounted(context, live.form).insights) return no(404)
      if (!(await mayRespond({ req, form: live.form }))) return no(403)
      const version = live.closed ? undefined : await usableVersion(req, live.form.id, live.latest, body.version as number)
      if (!version) return no(409)
      const { pages, welcome } = version.definition
      if (tooMany(pages.length)) return no(429)
      // Only what the form has, so nobody can fill up the database.
      const known = (page: unknown): page is string => (page === 'welcome' ? welcome !== undefined : pages.some(({ id }) => id === page))
      const { page, from } = body
      if (page !== undefined && !known(page)) return no(400)
      const counted: Counted[] = [
        ...(body.opened === true ? ['opened' as const] : []), ...(body.started === true ? ['started' as const] : []),
        ...(page === undefined ? [] : [`reached:${page}` as const]),
        // Also without a new page: after going back, they can leave one for a page they had seen. It can be gone, when the form changed while someone was filling it in.
        ...(known(from) && from !== page ? [`passed:${from}` as const] : []),
      ]
      try {
        await addCounts(context, payload, live.form.id, version.number, counted)
        return reply(req, { ok: true }, 200)
      } catch (error) {
        payload.logger.error({ msg: `[payload-forms] could not count a visit to form ${live.form.id}: ${safeMessage(error)}` })
        return no(503)
      }
    },
  }

  /** The numbers for whoever may read the responses to this form. */
  const insights: Endpoint = {
    path: '/:id/insights', method: 'get',
    handler: async (req) => {
      const { payload } = req
      const id = toId(context, payload, req.routeParams?.id)
      const none = () => reply(req, { ok: false, error: 'notFound' }, 404)
      if (id === undefined) return none()
      const responses = { collection: slugs.responses, req } as const
      const of: Where = { form: { equals: id } }
      // All there are, to find out whether this user sees them all. Only the comparison is told.
      const { totalDocs: existing } = await payload.count({ ...responses, where: { and: [of, ACCEPTED] }, overrideAccess: true })
      const visible = async (since?: string) => (await payload.count({ ...responses, where: { and: [of, ...(since ? [{ createdAt: { greater_than_equal: `${since}T00:00:00.000Z` } }] : [])] }, overrideAccess: false })).totalDocs
      // Fails for those who may not read responses at all. A site's own rule can also hide those of some forms.
      const seen = await visible()
      if (!(await mayReadLike(context, req, id)) || (existing > 0 ? !seen : !(await isTold(req)))) return none()

      const asked = Number(req.query?.days)
      const from = dayOf((PERIODS.includes(asked) ? asked : 30) - 1)
      const partial = seen < existing
      const { docs } = await payload.find({ collection: slugs.versions, where: of, sort: '-number', pagination: false, depth: 0, select: { number: true, definition: true, extensions: true, createdAt: true } as never, req, overrideAccess: false })
      const versions = docs as unknown as VersionDoc[]
      const sees = await seesRestrictedOn(context, req, id)
      const total = await visible(from)
      const { restricted, ...answers } = await readResponses(req, of, from, versions)
      const secret = sees ? [] : [...restricted, ...versions.flatMap(({ definition }) => restrictedIn(definition))]
      const told = secret.length ? versions.map(({ definition }) => revealing(definition, secret)) : []
      const withheld = { pages: [...new Set(told.flatMap(({ pages }) => pages))], questions: [...new Set(told.flatMap(({ questions }) => questions))] }

      return reply(req, {
        from, partial, withheld,
        ...(await readCounts(payload, id, from, versions, withheld.pages, { total, visible, partial })),
        answers: { ...answers, total, questions: answers.questions.filter(({ id }) => !withheld.questions.includes(id)) },
      } satisfies Insights, 200)
    },
  }

  /** Whether a form without responses may tell something. A site's own rule can't be asked about responses that aren't there, so only a plain yes counts. */
  async function isTold(req: PayloadRequest): Promise<boolean> {
    const rule = await ask(req.payload.collections[slugs.responses]!.config.access.read, slugs.responses, { req })
    if (typeof rule !== 'object') return rule
    // The plugin's own rule asks the form, as `mayReadLike` just did. Payload can have wrapped it, so what counts is what it says.
    const form = await ask(likeForm(context, 'read'), slugs.responses, { req })
    return Boolean(form) && stableStringify(rule) === stableStringify({ and: [...(typeof form === 'object' ? [form] : []), ACCEPTED] })
  }

  /** Reads what was sent, the newest first, and only what this user may see of it. */
  async function readResponses(req: PayloadRequest, of: Where, from: string, versions: readonly VersionDoc[]) {
    interface Row { id: Id; version: Id; answers: unknown; chosen?: unknown; withheld?: string[] | null; createdAt: string }
    const summary = createSummary(versions, types)
    const restricted = new Set<string>()
    let [read, unreadable] = [0, 0]
    let last: Row | undefined
    while (read < MOST) {
      const { docs } = await req.payload.find({
        collection: slugs.responses, sort: ['-createdAt', '-id'], limit: BATCH, pagination: false, depth: 0, req, overrideAccess: false,
        // `form` and `restricted` say what this user may not see. Without them, each response would be looked up again.
        select: { form: true, version: true, answers: true, chosen: true, restricted: true, withheld: true, createdAt: true } as never,
        // Continues after the last one and not at a page number: new ones can come in meanwhile.
        where: { and: [of, { createdAt: { greater_than_equal: `${from}T00:00:00.000Z` } }, ...(last ? [{ or: [{ createdAt: { less_than: last.createdAt } }, { and: [{ createdAt: { equals: last.createdAt } }, { id: { less_than: last.id } }] }] }] : [])] },
      })
      const rows = docs as unknown as Row[]
      for (const { version, answers, chosen, withheld } of rows) {
        for (const question of withheld ?? []) restricted.add(question)
        if (isEncrypted(answers)) unreadable++
        else summary.add(version, answers, chosen)
      }
      read += rows.length
      last = rows.at(-1)
      if (rows.length < BATCH) break
    }
    return { read, unreadable, restricted, questions: summary.result() }
  }

  async function readCounts(payload: Payload, form: Id, from: string, versions: readonly VersionDoc[], withheld: readonly string[], { total, visible, partial }: { total: number; visible: (since: string) => Promise<number>; partial: boolean }): Promise<Pick<Insights, 'visits' | 'pages'>> {
    // Nobody may read this collection. Whoever gets here may read the responses.
    const counts = { collection: slugs.counts, pagination: false, depth: 0, overrideAccess: true } as const
    const mine: Where = { form: { equals: String(form) } }
    const { docs: [first] } = await payload.find({ ...counts, where: mine, sort: 'day', limit: 1, select: { day: true } as never }) as unknown as { docs: CountDoc[] }
    const { docs } = await payload.find({ ...counts, where: { and: [mine, { day: { greater_than_equal: from } }] }, select: { version: true, what: true, total: true } as never }) as unknown as { docs: CountDoc[] }
    const all = addUp(docs)

    // Responses from before visits were counted would look as if nobody had opened the form.
    const since = !first ? null : first.day > from ? first.day : from
    const sent = since === from ? total : await visible(since ?? dayOf())
    const visits = { from: since, opened: all('opened'), started: all('started'), sent, deleted: partial ? 0 : Math.max(0, all('sent') - sent), before: total - sent }

    const [newest] = versions
    if (!newest) return { visits, pages: { since: null, list: [] } }
    // Someone who saw other pages says nothing about these. New wording changes nothing.
    const different = versions.findIndex(({ definition }) => pagesOf(definition).join() !== pagesOf(newest.definition).join())
    const same = different < 0 ? versions : versions.slice(0, different)
    const theirs = docs.filter(({ version }) => version >= same.at(-1)!.number)
    const there = addUp(theirs)
    return {
      visits,
      pages: {
        since: theirs.length < docs.length ? dayFrom(same.at(-1)!.createdAt) : null,
        list: withoutWithheld(pagesOf(newest.definition).map((id) => {
          const reached = there(`reached:${id}`)
          return { id, reached, stopped: Math.max(0, reached - there(`passed:${id}`)) }
        }), withheld, same.map(({ definition }) => definition)),
      },
    }
  }

  return [progress, insights]
}

const pagesOf = ({ pages, welcome }: FormDefinition): string[] => [...(welcome ? ['welcome'] : []), ...pages.map(({ id }) => id)]
/**
 * Leaving a page out isn't enough: how many stopped there is what is missing
 * between the others. So they count for a page before it that everybody sees,
 * as if they had never got any further. Without such a page, those before it
 * would give it away, so they are left out too.
 */
export function withoutWithheld(list: Insights['pages']['list'], withheld: readonly string[], definitions: readonly FormDefinition[]): Insights['pages']['list'] {
  const always = (id: string) => definitions.every(({ pages }) => pages.every((page) => page.id !== id || (!page.showWhen && page.questions.some(({ hidden, showWhen }) => !hidden && !showWhen))))
  let kept: Insights['pages']['list'] = []
  let before: Insights['pages']['list'][number] | undefined
  for (const page of list) {
    if (!withheld.includes(page.id)) {
      kept.push({ ...page })
      if (always(page.id)) before = kept.at(-1)
    } else if (before) Object.assign(before, { stopped: before.stopped + page.stopped, merged: true })
    else kept = []
  }
  return kept
}
function addUp(docs: readonly CountDoc[]): (what: Counted) => number {
  const totals = new Map<Counted, number>()
  for (const { what, total } of docs) totals.set(what, (totals.get(what) ?? 0) + total)
  return (what) => totals.get(what) ?? 0
}
const dayFrom = (date: string) => new Date(date).toISOString().slice(0, 10)
