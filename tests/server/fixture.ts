import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig, getPayload, handleEndpoints, type CollectionConfig, type Payload, type Plugin, type SanitizedConfig } from 'payload'
import { formsPlugin, type FormDefinition, type FormsPluginOptions } from '../../src/index.js'
import { fakeMongo } from './fakeMongo.js'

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

/** MongoDB when `MONGODB_URL` is set: with transactions when it names a replica set, such as `mongodb://127.0.0.1:27017/?replicaSet=rs0`. `fake` and `fake-replica` are the stand-in in `fakeMongo.ts`. */
const mongodb = process.env.MONGODB_URL
export const databaseName = mongodb ? 'mongoose' : process.env.POSTGRES_URL ? 'postgres' : 'sqlite'
/** Whether the plugin stores a response in one transaction here. On MongoDB only with `save`: see `mongo.ts`. */
export const transactions = databaseName === 'postgres'

/** Whether there are transactions where a test asks for them. */
export const canHaveTransactions = !mongodb || mongodb === 'fake-replica' || mongodb.includes('replicaSet=')

/**
 * For the Local API. MongoDB with transactions refuses a write when someone else changed the document since Payload
 * read it, and there it's up to the caller to try again. Everywhere else, the first try has to work.
 */
export async function orAgain<Result>(work: () => Promise<Result>): Promise<Result> {
  if (!mongodb || !canHaveTransactions) return work()
  for (let tries = 0; ; tries++) {
    try { return await work() } catch (error) {
      if (tries > 8 || (error as { code?: unknown }).code !== 112) throw error
      await new Promise((next) => setTimeout(next, 20 * tries))
    }
  }
}

async function mongoDatabase(wanted: string) {
  const { mongooseAdapter } = await import('@payloadcms/db-mongodb')
  // Tests that ask for the stand-in run on the real server when there is one that can do the same.
  const real = mongodb && !mongodb.startsWith('fake') && (wanted === 'fake' || (wanted === 'fake-replica' && canHaveTransactions))
  const url = real ? mongodb : wanted
  if (url.startsWith('fake')) return mongooseAdapter({ url: 'mongodb://fake', afterCreateConnection: ({ connection }) => fakeMongo(connection as never, { transactions: url !== 'fake', strict: url === 'fake-strict' }) })
  const own = new URL(url)
  own.pathname = `/forms_${process.pid}_${++count}`
  // Without it, the first requests could come before the unique indexes are there.
  return mongooseAdapter({ url: own.href, ensureIndexes: true, ...(wanted === 'fake' && { transactionOptions: false }) })
}

interface Database { connections?: number; /** For SQLite. Postgres always has them, and MongoDB as `MONGODB_URL` says. */ transactions?: boolean; /** Ids that are UUIDs, on SQLite and Postgres. */ uuid?: boolean; mongo?: 'fake' | 'fake-replica' | 'fake-strict' | (string & {}) }
/** SQLite, Postgres when `POSTGRES_URL` is set (see scripts/test-postgres.sh), or MongoDB. Always a new, empty database. */
async function database({ connections, transactions, uuid, mongo = mongodb }: Database) {
  if (mongo) return mongoDatabase(mongo)
  const server = process.env.POSTGRES_URL
  // A file, not memory: parallel requests then behave as they would on a real site.
  if (!server) return sqliteAdapter({ client: { url: `file:${join(mkdtempSync(join(tmpdir(), 'payload-forms-')), 'test.db')}` }, ...(transactions && { transactionOptions: {} }), ...(uuid && { idType: 'uuid' }) })
  const [{ postgresAdapter }, { default: pg }] = await Promise.all([import('@payloadcms/db-postgres'), import('pg')])
  const name = `forms_${process.pid}_${++count}`
  const client = new pg.Client({ connectionString: `${server}/postgres` })
  await client.connect()
  await client.query(`create database ${name}`)
  await client.end()
  return postgresAdapter({ pool: { connectionString: `${server}/${name}`, ...(connections && { max: connections }) }, ...(uuid && { idType: 'uuid' }) })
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

export async function createSite(options: FormsPluginOptions = {}, { collections = [], plugins = [], ...db }: Database & { collections?: CollectionConfig[]; plugins?: Plugin[] } = {}): Promise<Site> {
  const config = await buildConfig({
    secret: 'forms-test-secret',
    telemetry: false,
    typescript: { autoGenerate: false },
    logger: { options: { level: 'silent' } },
    db: await database(db),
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
