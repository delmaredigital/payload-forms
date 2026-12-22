import { headersWithCors, type Endpoint, type PayloadRequest } from 'payload'
import { evaluateForm, type AnswerError } from '../core/index.js'
import { isRecord } from '../core/util.js'
import { findLive, toId, type VersionDoc } from './live.js'
import type { FormsContext, LiveForm } from './options.js'
import { art } from './art.js'
import { createMemoryStore } from './rateLimit.js'

export type SubmitErrorCode =
  | 'badRequest' | 'tooLarge' | 'tooManyRequests' | 'notFound' | 'notAllowed'
  | 'closed' | 'formChanged' | 'invalidAnswers' | 'verificationFailed' | 'unavailable'

export type SubmitResult =
  | { ok: true }
  | { ok: false; error: SubmitErrorCode; /** By question id, for `invalidAnswers`. */ answers?: Record<string, AnswerError> }

const STATUS: Record<SubmitErrorCode, number> = {
  badRequest: 400, tooLarge: 413, tooManyRequests: 429, notFound: 404, notAllowed: 403,
  closed: 410, formChanged: 409, invalidAnswers: 422, verificationFailed: 403, unavailable: 503,
}

export function createEndpoints(context: FormsContext): Endpoint[] {
  const { options, slugs, types } = context
  const { verify, graceMinutes = 60, maxBodyBytes = 262_144 } = options.submissions ?? {}
  const limit = options.submissions?.rateLimit === false ? undefined : {
    max: 30, windowSeconds: 600, store: createMemoryStore(), visitor: visitorAddress(options.submissions?.rateLimit?.proxies ?? 1), ...options.submissions?.rateLimit,
  }
  const mayRespond = options.access?.respond ?? (() => true)

  const reply = (req: PayloadRequest, body: object, status: number) =>
    Response.json(body, { status, headers: headersWithCors({ headers: new Headers({ 'Cache-Control': 'no-store' }), req }) })
  const refuse = (req: PayloadRequest, error: SubmitErrorCode, answers?: Record<string, AnswerError>) =>
    reply(req, { ok: false, error, ...(answers && { answers }) } satisfies SubmitResult, STATUS[error])
  const accept = (req: PayloadRequest) => reply(req, { ok: true } satisfies SubmitResult, 200)

  const read: Endpoint = {
    path: '/:id/live', method: 'get',
    handler: async (req) => {
      const live = await findLive(context, req.payload, req.routeParams?.id, req)
      if (!live) return refuse(req, 'notFound')
      if (!(await mayRespond({ req, form: live.form }))) return refuse(req, 'notAllowed')
      if (live.closed) return refuse(req, 'closed')
      return reply(req, { id: live.form.id, version: live.latest.number, definition: live.latest.definition } satisfies LiveForm, 200)
    },
  }

  const submit: Endpoint = {
    path: '/:id/submit', method: 'post',
    handler: async (req) => {
      const { payload } = req
      // Browsers ask permission before another site may send JSON, so this also stops plain cross-site form posts.
      if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return refuse(req, 'badRequest')

      // One spelling per form, so "1" and "01" can't be counted separately.
      const id = toId(context, payload, req.routeParams?.id)
      if (id === undefined) return refuse(req, 'notFound')
      const visitor = limit?.visitor(req)
      if (limit && visitor && (await limit.store.hit(`${id}:${visitor}`, limit.windowSeconds * 1000)) > limit.max) {
        return refuse(req, 'tooManyRequests')
      }

      const body = await readJson(req, maxBodyBytes)
      if (body === 'tooLarge') return refuse(req, 'tooLarge')
      if (!isRecord(body) || !Number.isSafeInteger(body.version) || typeof body.key !== 'string' || !/^[\w-]{16,64}$/.test(body.key)) {
        return refuse(req, 'badRequest')
      }
      const { key } = body

      const live = await findLive(context, payload, id, req)
      if (!live) return refuse(req, 'notFound')
      const { form, latest } = live
      if (!(await mayRespond({ req, form }))) return refuse(req, 'notAllowed')

      // A field people never see. Say it worked, so a bot learns nothing.
      if (body.trap) return accept(req)

      // Sent before, for example when the connection dropped during the reply.
      const alreadySaved = async () => (await payload.count({
        collection: slugs.responses, where: { and: [{ form: { equals: form.id } }, { key: { equals: key } }] },
        // Visitors cannot read responses. Only whether their own key exists is used.
        overrideAccess: true, req,
      })).totalDocs > 0
      if (await alreadySaved()) return accept(req)
      if (live.closed) return refuse(req, 'closed')

      const version = await usableVersion(req, form.id, latest, body.version as number)
      if (!version) return refuse(req, 'formChanged')

      const { answers, errors } = evaluateForm(version.definition, body.answers, types)
      if (Object.keys(errors).length) return refuse(req, 'invalidAnswers', errors)

      // Last, because most services accept a token only once.
      if (verify) {
        try {
          const token = typeof body.token === 'string' ? body.token : undefined
          if (!(await verify({ req, form, answers, token }))) return refuse(req, 'verificationFailed')
        } catch (error) {
          payload.logger.error({ msg: `[payload-forms] the spam check for form ${form.id} failed: ${safeMessage(error)}` })
          return refuse(req, 'unavailable')
        }
      }

      try {
        await payload.create({
          collection: slugs.responses,
          data: { form: form.id, version: version.id, answers, key, locale: toLocale(body.locale) },
          // Nobody may create responses directly. This is the checked way in.
          overrideAccess: true, req,
        })
      } catch (error) {
        // Two copies arrived together: the unique index let one through.
        if (await alreadySaved()) return accept(req)
        payload.logger.error({ msg: `[payload-forms] could not save a response to form ${form.id}: ${safeMessage(error)}` })
        return refuse(req, 'unavailable')
      }
      return accept(req)
    },
  }

  /** The version the visitor filled in: the live one, or one replaced only a short while ago. */
  async function usableVersion(req: PayloadRequest, form: number | string, latest: VersionDoc, number: number) {
    if (number === latest.number) return latest
    if (number < 1 || number > latest.number) return
    const { docs } = await req.payload.find({
      collection: slugs.versions, depth: 0, pagination: false, sort: 'number', limit: 2,
      where: { and: [{ form: { equals: form } }, { number: { in: [number, number + 1] } }] },
      // Visitors cannot read versions. This one was public when they opened the form.
      overrideAccess: true, req,
    })
    const [version, next] = docs as unknown as VersionDoc[]
    if (!version || !next || version.number !== number) return
    return Date.now() - Date.parse(next.createdAt) <= graceMinutes * 60_000 ? version : undefined
  }

  /** The pictures the templates use. */
  const picture: Endpoint = {
    path: '/art/:name', method: 'get',
    handler: (req) => {
      const name = String(req.routeParams?.name).replace(/\.svg$/, '')
      if (!Object.hasOwn(art, name)) return refuse(req, 'notFound')
      return new Response(art[name], { headers: headersWithCors({ req, headers: new Headers({
        'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
      }) }) })
    },
  }

  return [picture, read, submit]
}

/**
 * The visitor's address. Each proxy adds the address it was called from to the
 * end of `x-forwarded-for`, so only the last entries can be trusted: anything
 * before them may be made up by the visitor.
 */
function visitorAddress(proxies: number) {
  if (!Number.isInteger(proxies) || proxies < 1) {
    throw new Error('[payload-forms] `submissions.rateLimit.proxies` must be 1 or more. If no proxy stands in front of your server, set `submissions.rateLimit.visitor` instead.')
  }
  return (req: PayloadRequest): string | undefined => {
    const forwarded = req.headers.get('x-forwarded-for')?.split(',').map((address) => address.trim()).filter(Boolean)
    return forwarded?.length ? forwarded[Math.max(forwarded.length - proxies, 0)] : req.headers.get('x-real-ip')?.trim() || undefined
  }
}

const toLocale = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(value) ? value : undefined

/** Reads the body up to a limit, whatever its Content-Length says. */
async function readJson(req: PayloadRequest, maxBytes: number): Promise<unknown> {
  const reader = req.body?.getReader()
  if (!reader) return
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return 'tooLarge'
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/** Database errors can quote the whole query, answers included. Log only what the database itself said. */
function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const { cause } = error
  if (cause instanceof Error) return `${error.name}: ${cause.message}`
  return /failed query|params:/i.test(error.message) ? error.name : `${error.name}: ${error.message}`
}
