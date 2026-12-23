import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload, handleEndpoints, type CollectionConfig, type Payload, type Plugin, type SanitizedConfig } from 'payload'
import { formsPlugin, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'

export const definition: FormDefinition = {
  pages: [{ id: 'p1', questions: [
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'diet', type: 'radio', label: 'Diet', settings: { choices: [{ id: 'none', label: 'None' }, { id: 'other', label: 'Other' }] } },
    { id: 'detail', type: 'shortText', label: 'Which?', required: true, showWhen: { match: 'all', conditions: [{ question: 'diet', operator: 'is', value: 'other' }] } },
  ] }],
}
/** The same form with one label changed. */
export const relabeled = (label: string): FormDefinition => {
  const copy = structuredClone(definition)
  copy.pages[0]!.questions[0]!.label = label
  return copy
}

/** SQLite, or Postgres when `POSTGRES_URL` is set (see scripts/test-postgres.sh). Always a new, empty database. */
async function database(connections?: number, transactions = false) {
  const server = process.env.POSTGRES_URL
  // A file, not memory: parallel requests then behave as they would on a real site.
  if (!server) return sqliteAdapter({ client: { url: `file:${join(mkdtempSync(join(tmpdir(), 'payload-forms-')), 'test.db')}` }, ...(transactions && { transactionOptions: {} }) })
  const [{ postgresAdapter }, { default: pg }] = await Promise.all([import('@payloadcms/db-postgres'), import('pg')])
  const name = `forms_${process.pid}_${++count}`
  const client = new pg.Client({ connectionString: `${server}/postgres` })
  await client.connect()
  await client.query(`create database ${name}`)
  await client.end()
  return postgresAdapter({ pool: { connectionString: `${server}/${name}`, ...(connections && { max: connections }) } })
}

// Payload creates tables once per schema and process. Each site here has its own database.
process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'

let count = 0
export interface Site {
  payload: Payload
  config: SanitizedConfig
  /** Payload's own REST handler: routing, sign-in and access rules included. */
  request(method: string, path: string, body?: unknown, options?: { as?: string; headers?: Record<string, string>; raw?: string }): Promise<{ status: number; body: any; headers: Headers }>
  submit(form: unknown, body: Record<string, unknown>, headers?: Record<string, string>): Promise<{ status: number; body: any }>
  /** The reply itself, before it is read. */
  send(method: string, path: string, body?: unknown, options?: { as?: string; headers?: Record<string, string>; raw?: string }): Promise<Response>
  /** A reply that isn't JSON. */
  text(path: string, as?: string): Promise<{ status: number; body: string; headers: Headers }>
  tokens: { editor: string; customer: string }
  createForm(data?: Record<string, unknown>): Promise<{ id: number | string }>
}

export const key = () => `key-${String(++count).padStart(16, '0')}`

export async function createSite(options: FormsPluginOptions = {}, { connections, transactions, collections = [], plugins = [] }: { connections?: number; /** For SQLite. Postgres always has them. */ transactions?: boolean; collections?: CollectionConfig[]; plugins?: Plugin[] } = {}): Promise<Site> {
  const config = await buildConfig({
    secret: 'forms-test-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    logger: { options: { level: 'silent' } },
    db: await database(connections, transactions),
    admin: { user: 'users' },
    collections: [
      { slug: 'users', auth: true, fields: [] },
      { slug: 'customers', auth: true, fields: [{ name: 'delivery', type: 'text' }] },
      ...collections,
    ],
    plugins: [formsPlugin(options), ...plugins],
  })
  const cacheKey = `forms-${++count}`
  const payload = await getPayload({ config, key: cacheKey })

  const login = async (collection: 'users' | 'customers') => {
    const data = { email: `${collection}@example.com`, password: 'test-password' }
    await payload.create({ collection, data, overrideAccess: true } as never)
    return (await payload.login({ collection, data } as never) as { token: string }).token
  }
  const tokens = { editor: await login('users'), customer: await login('customers') }

  const send = (method: string, path: string, body?: unknown, { as, headers, raw }: { as?: string; headers?: Record<string, string>; raw?: string } = {}) =>
    handleEndpoints({
      config, payloadInstanceCacheKey: cacheKey,
      request: new Request(`http://localhost:3000/api${path}`, {
        method,
        headers: { ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...(as && { authorization: `JWT ${as}` }), ...headers },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      }),
    } as Parameters<typeof handleEndpoints>[0])
  const request: Site['request'] = async (...args) => {
    const response = await send(...args)
    return { status: response.status, body: await response.json().catch(() => undefined), headers: response.headers }
  }
  return {
    payload, config, request, send, tokens,
    text: async (path, as) => {
      const response = await send('GET', path, undefined, { as })
      return { status: response.status, body: await response.text(), headers: response.headers }
    },
    submit: (form, body, headers) => request('POST', `/forms/${form}/submit`, { version: 1, key: key(), ...body }, { headers }),
    createForm: (data) => payload.create({ collection: 'forms', data: { title: 'Sign up', definition, _status: 'published', ...data }, overrideAccess: true } as never),
  }
}
