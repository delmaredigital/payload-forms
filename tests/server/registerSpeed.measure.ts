/*
 * How long booking and opening take with many people in one register, through Payload. Not a test: it asserts nothing
 * about time. `npx vitest run --config tests/server/measure.config.ts` for SQLite, and the same `--config` after
 * `scripts/test-postgres.sh` or `scripts/test-mongodb.sh`. The figures go to the file in MEASURE_OUT.
 */
import { appendFileSync } from 'node:fs'
import { it } from 'vitest'
import { getLiveForm } from '../../src/index.js'
import { encrypt } from '../../src/server/encrypt.js'
import { createSite, databaseName } from './fixture.js'

const SECRET = 'a-key-of-its-own'
const ms = (value: number) => `${Math.round(value)} ms`
const middle = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)]!

it.each([[false], [true]])('encrypted: %s', async (encrypted) => {
  const site = await createSite({
    submissions: { rateLimit: false }, ...(encrypted && { responses: { encrypt: SECRET } }),
    choiceSources: [{ name: 'courses', collection: 'courses', where: () => ({ open: { equals: true } }), places: (doc) => doc.places ?? null }],
  }, { connections: 20, collections: [{ slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'open', type: 'checkbox' }, { name: 'places', type: 'number' }] }] })
  const all = { overrideAccess: true, showHiddenFields: true } as const
  for (let index = 0; index < 6; index++) await site.payload.create({ collection: 'courses', data: { title: `Course ${index}`, open: true, places: 5000 }, ...all } as never)
  const { id } = await site.createForm({ definition: { pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }, { id: 'course', type: 'radio', label: 'Course', required: true, settings: { choicesFrom: 'courses' } }] }] } })
  // Later than the time in which every visit counts again who came just before publishing.
  await site.payload.db.updateMany({ collection: 'form-versions', where: { form: { equals: id } }, data: { createdAt: new Date(Date.now() - 3_600_000).toISOString() } } as never)
  const live = (await getLiveForm(site.payload, id))!
  const picks = (live.definition.pages[0]!.questions[1]!.settings!.choices as { id: string }[]).map((choice) => choice.id)
  let who = 0
  const book = async () => { const start = performance.now(); const { body } = await site.submit(id, { answers: { email: `p${++who}@example.com`, course: picks[who % 6] } }); return { ms: performance.now() - start, ok: body.ok === true } }
  await book()
  const row = async () => await site.payload.findByID({ collection: 'form-places', id: 'shared/main/', ...all } as never) as any
  for (const size of [100, 5000, 20000]) {
    const { revision, ledger } = await row()
    const plain = encrypted ? (await import('../../src/server/encrypt.js')).decrypt(ledger, SECRET) as any : ledger
    const taken = Object.fromEntries(Array.from({ length: size }, (_, n) => [`01890000-0000-7000-8000-${String(n).padStart(12, '0')}`, { form: String(id), amount: 1, pools: [`form/${id}`, `doc/courses/${1000 + (n % 60)}-tqqa5s`], at: Date.now() }]))
    const full = { ...plain, taken }
    const totals = { forms: full.forms, taken: { [`form/${id}`]: size }, waiting: [] }
    const text = JSON.stringify(full)
    await site.payload.db.updateOne({ collection: 'form-places', where: { id: { equals: 'shared/main/' } }, data: { revision: revision + 1, ledger: encrypted ? encrypt(full, SECRET) : full, totals: encrypted ? encrypt(totals, SECRET) : totals } } as never)
    const open: number[] = []
    for (let turn = 0; turn < 15; turn++) { const start = performance.now(); await getLiveForm(site.payload, id); open.push(performance.now() - start) }
    // What opening would take if it read everyone who has a place.
    const whole: number[] = []
    for (let turn = 0; turn < 5; turn++) { const start = performance.now(); const { ledger: one } = await row(); if (encrypted) (await import('../../src/server/encrypt.js')).decrypt(one, SECRET); whole.push(performance.now() - start) }
    const alone: number[] = []
    for (let turn = 0; turn < 7; turn++) alone.push((await book()).ms)
    const start = performance.now()
    const many = await Promise.all(Array.from({ length: 30 }, book))
    const took = performance.now() - start
    appendFileSync(process.env.MEASURE_OUT ?? 'register-speed.txt', `${databaseName} ${encrypted ? 'encrypted' : 'plain'} ${size} entries (${(text.length / 1e6).toFixed(2)} MB): open ${ms(middle(open))}, only reading the whole register ${ms(middle(whole))}; book alone ${ms(middle(alone))}; 30 at once ${ms(took)} in all, middle ${ms(middle(many.map((one) => one.ms)))}, refused ${many.filter(({ ok }) => !ok).length}\n`)
  }
}, 170_000)
