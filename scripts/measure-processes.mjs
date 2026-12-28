/*
 * Books from several processes at once, as a site on several servers or on serverless functions does: first the last
 * places of a course, where exactly as many people as there are places may get one, then with room for everyone, to see
 * how long it takes and how many are turned away. Needs `pnpm build`, and POSTGRES_URL or MONGODB_URL of an empty server.
 *
 *   node scripts/measure-processes.mjs [processes] [people at once] [entries, …]
 */
import { fork } from 'node:child_process'
import { buildConfig, getPayload, handleEndpoints } from 'payload'
import { formsPlugin, getLiveForm } from '../dist/index.js'

const all = { overrideAccess: true, showHiddenFields: true }
async function start(name, create) {
  process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'
  const { MONGODB_URL, POSTGRES_URL } = process.env
  let db
  if (MONGODB_URL) {
    const { mongooseAdapter } = await import('@payloadcms/db-mongodb')
    const url = new URL(MONGODB_URL)
    url.pathname = `/${name}`
    db = mongooseAdapter({ url: url.href, ensureIndexes: create })
  } else {
    const { postgresAdapter } = await import('@payloadcms/db-postgres')
    if (create) {
      const { default: pg } = await import('pg')
      const client = new pg.Client({ connectionString: `${POSTGRES_URL}/postgres` })
      await client.connect(); await client.query(`create database ${name}`); await client.end()
    }
    db = postgresAdapter({ push: create, pool: { connectionString: `${POSTGRES_URL}/${name}`, max: 15 } })
  }
  const config = await buildConfig({
    secret: 'only-to-measure', telemetry: false, typescript: { autoGenerate: false }, logger: { options: { level: 'silent' } }, db, admin: { user: 'users' },
    collections: [{ slug: 'users', auth: true, fields: [] }, { slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'places', type: 'number' }] }],
    plugins: [formsPlugin({ submissions: { rateLimit: false }, choiceSources: [{ name: 'courses', collection: 'courses', places: (doc) => doc.places ?? null }] })],
  })
  return { config, payload: await getPayload({ config }) }
}
const submit = async (config, form, course, who) => {
  const started = performance.now()
  const request = new Request(`http://localhost:3000/api/forms/${form}/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: 1, key: `key-${who}`.padEnd(24, '0'), answers: { email: `${who}@example.com`, course } }) })
  const { ok, booking, error } = await (await handleEndpoints({ config, request })).json()
  return { ms: performance.now() - started, result: ok ? booking : error }
}

if (process.env.MEASURE_CHILD) {
  const { config } = await start(process.env.MEASURE_CHILD, false)
  process.on('message', async ({ form, course, people, round }) => process.send(await Promise.all(Array.from({ length: people }, (_, at) => submit(config, form, course, `${round}-${process.pid}-${at}`)))))
  process.send('ready')
} else {
  const [processes = 3, people = 30, ...sizes] = process.argv.slice(2).map(Number)
  const name = `measure_${process.pid}`
  const { payload } = await start(name, true)
  const definition = { pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }, { id: 'course', type: 'radio', label: 'Course', settings: { choicesFrom: 'courses' } }] }] }
  // Two forms with the same courses. Every other process uses the other one.
  const forms = []
  for (let at = 0; at < 2; at++) forms.push((await payload.create({ collection: 'forms', data: { title: 'Sign up', definition, _status: 'published' }, ...all })).id)
  const hour = new Date(Date.now() - 3_600_000).toISOString()
  await payload.db.updateMany({ collection: 'form-versions', where: { id: { exists: true } }, data: { createdAt: hour } })
  const course = async (places) => { const { id } = await payload.create({ collection: 'courses', data: { title: `Course with ${places}`, places }, ...all }); const live = await getLiveForm(payload, forms[0]); return live.definition.pages[0].questions[1].settings.choices.find((choice) => choice.id.split('-')[0] === String(id).split('-')[0]).id }
  const children = await Promise.all(Array.from({ length: processes }, () => new Promise((ready, fail) => { const child = fork(new URL(import.meta.url), { env: { ...process.env, MEASURE_CHILD: name } }); child.once('message', () => ready(child)); child.once('exit', fail) })))
  let round = 0
  const everyone = async (pick) => {
    round++
    const started = performance.now()
    const replies = (await Promise.all(children.map((child, at) => new Promise((done) => { child.once('message', done); child.send({ form: forms[at % 2], course: pick, people: Math.ceil(people / processes), round }) })))).flat()
    const count = replies.reduce((found, { result }) => ({ ...found, [result]: (found[result] ?? 0) + 1 }), {})
    return { all: Math.round(performance.now() - started), middle: Math.round(replies.map(({ ms }) => ms).sort((a, b) => a - b)[replies.length >> 1]), count }
  }
  const [roomy] = [await course(100_000)]
  await everyone(roomy)
  let wrong = 0
  for (const size of sizes.length ? sizes : [5000, 20000]) {
    const register = await payload.findByID({ collection: 'form-places', id: 'shared/main/', ...all })
    const taken = Object.fromEntries(Array.from({ length: size }, (_, n) => [`01890000-0000-7000-8000-${String(n).padStart(12, '0')}`, { form: String(forms[0]), amount: 1, pools: [`form/${forms[0]}`, `doc/courses/${1000 + (n % 60)}-tqqa5s`], at: Date.now() }]))
    await payload.db.updateOne({ collection: 'form-places', where: { id: { equals: 'shared/main/' } }, data: { revision: register.revision + 1, ledger: { ...register.ledger, taken }, totals: { ...register.totals, taken: { [`form/${forms[0]}`]: size }, waiting: [] } } })
    const few = Math.floor(people / 3)
    const last = await course(few)
    const scarce = await everyone(last)
    const { ledger } = await payload.findByID({ collection: 'form-places', id: 'shared/main/', ...all })
    const inRegister = Object.values(ledger.taken).filter(({ pools }) => pools.includes(`doc/courses/${last}`)).length
    const stored = (await payload.find({ collection: 'form-responses', pagination: false, where: { booking: { equals: 'confirmed' } }, ...all })).docs.filter(({ answers }) => answers.course === last).length
    const told = scarce.count.confirmed ?? 0
    const right = stored <= few && inRegister === stored && told === stored
    if (!right) wrong++
    const room = await everyone(roomy)
    const turnedAway = room.count.unavailable ?? 0
    console.log(`${payload.db.name}, ${processes} processes, ${size} entries: last ${few} places for ${people} people → ${told} told yes, ${stored} stored, ${inRegister} in the register: ${right ? 'right' : 'WRONG'} (${JSON.stringify(scarce.count)}, ${scarce.all} ms); room for all → ${room.all} ms in all, middle ${room.middle} ms, turned away ${turnedAway} of ${people}`)
  }
  for (const child of children) child.kill()
  process.exit(wrong ? 1 : 0)
}
