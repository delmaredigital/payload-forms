import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Where } from 'payload'
import { expect, it } from 'vitest'
import { createSite } from './fixture.js'

type Id = number | string
// Rules that say "not" about a field with several values.
it.each<[string, (b: Id) => Where]>([
  ['not_equals', (b) => ({ others: { not_equals: b } })],
  ['not_in', (b) => ({ others: { not_in: [b] } })],
  ['not_equals in or', (b) => ({ or: [{ others: { not_equals: b } }] })],
  ['text not_equals', () => ({ words: { not_equals: 'secret' } })],
  ['text not_in', () => ({ words: { not_in: ['secret'] } })],
  ['rows not_equals', () => ({ 'rows.word': { not_equals: 'secret' } })],
  ['select not_equals', () => ({ kinds: { not_equals: 'secret' } })],
])('shows no more of the responses than of the forms: %s', async (_, rule) => {
  let where: Where = {}
  const site = await createSite({
    submissions: { rateLimit: false },
    access: { manage: () => where },
    overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields,
      { name: 'others', type: 'relationship', relationTo: 'teams' as never, hasMany: true },
      { name: 'words', type: 'text', hasMany: true },
      { name: 'kinds', type: 'select', hasMany: true, options: ['open', 'secret'] },
      { name: 'rows', type: 'array', fields: [{ name: 'word', type: 'text' }] },
    ] }) },
  }, { collections: [{ slug: 'teams', fields: [{ name: 'name', type: 'text' }] }] })
  const team = async (name: string) => (await site.payload.create({ collection: 'teams' as never, data: { name } as never, overrideAccess: true }) as { id: Id }).id
  const [a, b] = [await team('a'), await team('b')]
  const fields = (teams: Id[], words: string[]) => ({ others: teams, words, kinds: words, rows: words.map((word) => ({ word })) })
  const open = (await site.createForm({ title: 'open', ...fields([a], ['open']) })).id
  const mixed = (await site.createForm({ title: 'mixed', ...fields([a, b], ['open', 'secret']) })).id
  for (const id of [open, mixed]) expect((await site.submit(id, { answers: { email: 'x@example.com', diet: 'none' } })).body).toEqual({ ok: true })
  where = rule(b)
  const list = async (path: string) => { const { status, body } = await site.request('GET', `/${path}?limit=50&depth=0`, undefined, { as: site.tokens.editor }); expect(status).toBe(200); return body.docs as any[] }
  const forms = (await list('forms')).map(({ id }) => id)
  const seen = { responses: (await list('form-responses')).map(({ form }) => form), published: (await list('form-versions')).map(({ form }) => form), history: [...new Set((await list('forms/versions')).map(({ parent }) => parent))] }
  expect({ forms, ...seen }).toEqual({ forms: [open], responses: [open], published: [open], history: [open] })
}, 60_000)

it('keeps files of restricted questions from those who may not see the answers, with such a rule too', async () => {
  let where: Where = {}
  const site = await createSite({
    uploads: { staticDir: mkdtempSync(join(tmpdir(), 'form-files-')) }, submissions: { rateLimit: false },
    access: { readRestricted: () => where },
    overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, { name: 'words', type: 'text', hasMany: true }] }) },
  })
  const send = async (words: string[]) => {
    const { id } = await site.createForm({ title: words.join(), words, definition: { pages: [{ id: 'p', questions: [{ id: 'scan', type: 'file', label: 'Scan', restricted: true }] }] } })
    const { body } = await site.request('POST', `/forms/${id}/files?${new URLSearchParams({ question: 'scan', ending: 'pdf', version: '1' })}`, undefined, { raw: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF') as never, headers: { 'content-type': 'application/octet-stream' } })
    expect((await site.submit(id, { answers: { scan: [{ id: body.file, name: 'a.pdf', size: 1, type: '' }] } })).body).toEqual({ ok: true })
    return id
  }
  const open = await send(['open'])
  await send(['open', 'secret'])
  where = { words: { not_equals: 'secret' } }
  const { status, body } = await site.request('GET', '/form-files?limit=50&depth=0', undefined, { as: site.tokens.editor })
  expect(status).toBe(200)
  expect(body.docs.map(({ form }: any) => form)).toEqual([open])
}, 60_000)

it.each<[string, Where]>([
  ['in', { tag: { in: ['open', null as never] } }],
  ['in as text', { tag: { in: 'open,null' } }],
  ['a number that is none', { size: { equals: 'x' } }],
  ['a day that is none', { day: { equals: '' } }],
  ['equals', { tag: { equals: null } }],
  ['exists', { tag: { exists: false } }],
])('shows nothing whose form is gone to those who may see forms without a value: %s', async (_, where) => {
  const site = await createSite({
    submissions: { rateLimit: false }, access: { manage: () => where },
    overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, { name: 'tag', type: 'text' }, { name: 'size', type: 'number' }, { name: 'day', type: 'date' }] }) },
  })
  const { id: form } = await site.createForm()
  // The database keeps a form that has responses, but the log of follow-ups can outlive one.
  const entry = async (data: object) => (await site.payload.create({ collection: 'form-deliveries', data: { followUp: {}, status: 'sent', attempts: 1, tries: 1, ...data } as never, overrideAccess: true })).id
  const kept = await entry({ form })
  const orphan = await entry({})
  const { status, body } = await site.request('GET', '/form-deliveries?limit=50&depth=0', undefined, { as: site.tokens.editor })
  expect(status).toBe(200)
  expect(body.docs.map(({ id }: any) => id)).not.toContain(orphan)
  // The same rule shows the form itself or not, and its entry with it.
  const forms = (await site.request('GET', '/forms?depth=0', undefined, { as: site.tokens.editor })).body.docs
  expect(body.docs.map(({ id }: any) => id)).toEqual(forms.length ? [kept] : [])
}, 60_000)
