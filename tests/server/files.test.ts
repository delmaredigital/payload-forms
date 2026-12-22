import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { runFormTasks, type FormDefinition } from '../../src/index.js'
import { newId } from '../../src/server/ids.js'
import { createSite, key, type Site } from './fixture.js'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'cv', type: 'file', label: 'CV', settings: { kinds: ['pdf', 'document'], maxFiles: 2 } },
  { id: 'photo', type: 'file', label: 'Photo', settings: { kinds: ['image'] } },
] }] }
const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const staticDir = mkdtempSync(join(tmpdir(), 'form-files-'))
let site: Site
let form: number | string
beforeAll(async () => {
  site = await createSite({ uploads: { maxBytes: 2000, staticDir }, submissions: { rateLimit: false } })
  form = (await site.createForm({ definition })).id
}, 30_000)

const upload = (data: Buffer, { question = 'cv', ending = 'pdf', version = 1, id = form, type = 'application/octet-stream' }: Record<string, any> = {}) =>
  site.request('POST', `/forms/${id}/files?${new URLSearchParams({ question, ending, version: String(version) })}`, undefined, { raw: data as never, headers: { 'content-type': type } })
const token = async (...args: Parameters<typeof upload>) => { const { body } = await upload(...args); expect(body.ok).toBe(true); return body.file as string }
const answer = (id: unknown, name = 'My CV.pdf') => ({ id, name, size: 9_999, type: 'text/html' })
const responses = async () => (await site.request('GET', '/form-responses?limit=100&sort=-createdAt', undefined, { as: site.tokens.editor })).body.docs

describe('files', () => {
  it('stores a file, ties it to the response and lets only the team open it', async () => {
    const file = await token(pdf)
    expect((await site.submit(form, { answers: { cv: [answer(file)] } })).body).toEqual({ ok: true })
    const [response] = await responses()
    // The server's own facts, not the visitor's.
    const [stored] = response.answers.cv
    expect(stored).toEqual({ id: expect.anything(), name: 'My CV.pdf', size: pdf.byteLength, type: 'application/pdf' })
    expect(JSON.stringify(response)).not.toContain(file)

    const open = `/form-files/${stored.id}/open`
    expect((await site.text(open)).status).toBe(404)
    expect((await site.text(open, site.tokens.customer)).status).toBe(404)
    const redirect = await site.text(open, site.tokens.editor)
    expect(redirect.status).toBe(302)
    const path = new URL(redirect.headers.get('location')!, 'http://localhost:3000').pathname.replace(/^\/api/, '')
    expect(path).not.toContain('CV')
    expect((await site.text(path)).status).toBe(403)
    const download = await site.text(path, site.tokens.editor)
    expect(download).toMatchObject({ status: 200, body: pdf.toString() })
    expect(download.headers.get('content-disposition')).toBe('attachment')
    expect(download.headers.get('x-content-type-options')).toBe('nosniff')
    // Never through Payload's own routes, not even for the team.
    for (const as of [undefined, site.tokens.customer, site.tokens.editor]) {
      expect((await site.request('POST', '/form-files', { form, question: 'cv', token: 'x' }, { as })).status).toBe(403)
      expect((await site.request('DELETE', `/form-files/${stored.id}`, undefined, { as })).status).toBe(403)
    }
    expect((await site.request('GET', '/form-files')).status).toBe(403)
    expect(JSON.stringify((await site.request('GET', '/form-files', undefined, { as: site.tokens.editor })).body)).not.toContain('token')
    expect((await site.text(`/forms/${form}/export`, site.tokens.editor)).body).toContain('My CV.pdf')

    // Deleting the response deletes the file too.
    const before = readdirSync(staticDir).length
    expect((await site.request('DELETE', `/form-responses/${response.id}`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect(readdirSync(staticDir)).toHaveLength(before - 1)
  })

  it.each([
    ['another ending', pdf, { ending: 'png' }, 'fileType'], ['a page', Buffer.from('<script>'), { ending: 'html' }, undefined], ['an ending of every object', pdf, { ending: 'constructor' }, undefined],
    ['other content', Buffer.from('<html><script>'), {}, 'fileContent'], ['a program named like a text', Buffer.from('MZ\0\0'), { ending: 'txt' }, 'fileContent'],
    ['too much', Buffer.concat([pdf, Buffer.alloc(2000)]), {}, 'fileTooLarge'], ['nothing', Buffer.alloc(0), {}, 'fileEmpty'],
  ])('refuses %s', async (_, data, options, code) => {
    const before = readdirSync(staticDir).length
    const { status, body } = await upload(data, options)
    expect(body).toMatchObject(code ? { ok: false, error: 'badFile', problem: { code } } : { ok: false, error: 'badRequest' })
    expect(status).toBe(code ? 422 : 400)
    expect(readdirSync(staticDir)).toHaveLength(before)
  })

  it('takes files only for a question of a live form, and only as a request other sites can’t fake', async () => {
    expect((await upload(pdf, { type: 'text/plain' })).status).toBe(400)
    expect((await upload(pdf, { type: 'multipart/form-data; boundary=x' })).status).toBe(400)
    expect((await upload(pdf, { question: 'nope' })).status).toBe(400)
    expect((await upload(pdf, { version: 9 })).status).toBe(409)
    expect((await upload(pdf, { id: 99_999 })).status).toBe(404)
    const draft = await site.createForm({ definition, _status: 'draft' })
    expect((await upload(pdf, { id: draft.id })).status).toBe(404)
    const closed = await site.createForm({ definition, acceptingResponses: false })
    expect((await upload(pdf, { id: closed.id })).status).toBe(410)
  })

  it('refuses files of others, of other questions, used ones and made-up ones', async () => {
    const [mine, photo] = [await token(pdf), await token(png, { question: 'photo', ending: 'png' })]
    const other = await site.createForm({ definition })
    const foreign = await token(pdf, { id: other.id })
    const missing = { ok: false, error: 'invalidAnswers', answers: { cv: { code: 'fileMissing' } } }
    const stored = (await site.payload.find({ collection: 'form-files', overrideAccess: true, limit: 1 } as never)).docs[0]!
    for (const id of [foreign, photo, 'x'.repeat(32), stored.id, String(stored.id)]) expect((await site.submit(form, { answers: { cv: [answer(id)] } })).body, String(id)).toEqual(missing)
    expect((await site.submit(form, { answers: { cv: [answer(mine), answer(mine)] } })).body).toEqual(missing)
    expect((await site.submit(form, { answers: { cv: [answer(mine, 'My CV.docx')] } })).body).toEqual(missing)
    expect((await site.submit(form, { answers: { cv: [answer(mine)], photo: [answer(photo, 'me.png')] } })).body).toEqual({ ok: true })
    expect((await site.submit(form, { answers: { cv: [answer(mine)] } })).body).toEqual(missing)
    expect((await site.submit(form, { answers: { cv: [answer(mine, 'evil\u202efdp.exe')] } })).body).toMatchObject({ answers: { cv: { code: 'invalid' } } })
  })

  it('gives a file to one of two responses that ask for it at the same moment', async () => {
    const shared = await token(pdf)
    const extra = [await token(pdf), await token(pdf)]
    const before = (await responses()).length
    const replies = await Promise.all(extra.map((own) => site.submit(form, { answers: { cv: [answer(own), answer(shared)] } })))
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 422])
    const all = await responses()
    expect(all).toHaveLength(before + 1)
    for (const { id } of all[0].answers.cv) {
      expect(await site.payload.findByID({ collection: 'form-files', id, depth: 0, overrideAccess: true } as never)).toMatchObject({ response: all[0].id })
    }
    // The other visitor's own file is free again.
    const loser = extra[replies.findIndex(({ status }) => status === 422)]!
    expect((await site.submit(form, { answers: { cv: [answer(loser)] } })).body).toEqual({ ok: true })
  })

  it('lets go of a file only while it still belongs to the cancelled response', async () => {
    const mine = await token(pdf)
    expect((await site.submit(form, { answers: { cv: [answer(mine)] } })).body).toEqual({ ok: true })
    const [taken] = await responses()
    const file = taken.answers.cv[0].id
    const data = { id: newId(), form, version: taken.version.id ?? taken.version, status: 'new', key: key(), answers: {}, state: 'cancelled', todo: { files: [file], followUps: [] }, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() }
    await site.payload.db.create({ collection: 'form-responses', data } as never)
    // As if another server had let go of it a moment ago, and the visitor had sent it again.
    const real = site.payload.find
    let stale = false
    const spy = vi.spyOn(site.payload, 'find').mockImplementation((async (args: any) => {
      if (stale || args.collection !== 'form-files' || args.where?.response?.equals !== data.id) return real.call(site.payload, args)
      stale = true
      return { docs: [{ id: file }] }
    }) as never)
    await runFormTasks(site.payload)
    spy.mockRestore()
    expect(stale).toBe(true)
    expect((await responses()).map((doc: { id: string }) => doc.id)).not.toContain(data.id)
    expect(await site.payload.findByID({ collection: 'form-files', id: file, depth: 0, overrideAccess: true } as never)).toMatchObject({ response: taken.id })
  })

  it('stores a response once when it is sent twice', async () => {
    const body = { key: 'the-same-key-twice', answers: { cv: [answer(await token(pdf))] } }
    const before = (await responses()).length
    const replies = await Promise.all([site.submit(form, body), site.submit(form, body)])
    expect(replies.map(({ body: { ok } }) => ok)).toEqual([true, true])
    expect((await site.submit(form, body)).body).toEqual({ ok: true })
    expect(await responses()).toHaveLength(before + 1)
  })

  it('deletes files nobody sent the form with, after a day', async () => {
    const file = await token(pdf)
    const find = async () => (await site.payload.find({ collection: 'form-files', overrideAccess: true, showHiddenFields: true, where: { token: { equals: file } } } as never)).docs[0] as { id: number; filename: string } | undefined
    const { id, filename } = (await find())!
    await runFormTasks(site.payload)
    expect(existsSync(join(staticDir, filename))).toBe(true)
    await site.payload.db.updateOne({ collection: 'form-files', id, data: { createdAt: new Date(Date.now() - 25 * 3_600_000).toISOString() } } as never)
    await runFormTasks(site.payload)
    expect(await find()).toBeUndefined()
    expect(existsSync(join(staticDir, filename))).toBe(false)
  })

  it('asks the spam check for each file, before reading it', async () => {
    const verify = vi.fn(({ token }: { token?: string }) => token === 'fresh')
    const checked = await createSite({ uploads: { staticDir }, submissions: { rateLimit: false, verify } })
    const { id } = await checked.createForm({ definition })
    const send = (headers: Record<string, string> = {}) => checked.request('POST', `/forms/${id}/files?question=cv&ending=pdf&version=1`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream', ...headers } })
    expect(await send()).toMatchObject({ status: 403, body: { error: 'verificationFailed' } })
    expect(await send({ 'x-form-token': 'fresh' })).toMatchObject({ status: 200, body: { ok: true } })
    expect(verify.mock.lastCall![0]).toMatchObject({ sending: 'file', answers: {}, form: { id } })
  }, 30_000)

  it('holds only so many files nobody sent the form with', async () => {
    const small = await createSite({ uploads: { staticDir, maxWaiting: 2 }, submissions: { rateLimit: false } })
    const { id } = await small.createForm({ definition })
    const send = () => small.request('POST', `/forms/${id}/files?question=cv&ending=pdf&version=1`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream' } })
    const first = await send()
    await send()
    expect((await send()).status).toBe(503)
    expect((await small.submit(id, { answers: { cv: [answer(first.body.file)] } })).body).toEqual({ ok: true })
    expect((await send()).status).toBe(200)
  }, 30_000)

  it('lets nobody pass options for Payload’s own work with pictures', async () => {
    const create = vi.spyOn(site.payload, 'create')
    const edits = '&uploadEdits[widthInPixels]=20000&uploadEdits[heightInPixels]=20000&uploadEdits[crop][width]=100'
    const { body } = await site.request('POST', `/forms/${form}/files?question=photo&ending=png&version=1${edits}`, undefined, { raw: png as never, headers: { 'content-type': 'application/octet-stream' } })
    expect(body.ok).toBe(true)
    expect((create.mock.lastCall![0] as { req: { query: object } }).req.query).not.toHaveProperty('uploadEdits')
    expect((await site.request('POST', `/forms/${form}/submit?${edits.slice(1)}`, { version: 1, key: 'a-key-of-its-own-1', answers: { photo: [answer(body.file, 'me.png')] } })).body).toEqual({ ok: true })
    // Neither the response nor anything else was made with them.
    for (const [args] of create.mock.calls) expect((args as { req?: { query?: object } }).req?.query ?? {}).not.toHaveProperty('uploadEdits')
    const [response] = await responses()
    expect(response.answers.photo[0].size).toBe(png.byteLength)
    create.mockRestore()
  })

  it('has no file questions and no route without the option', async () => {
    const plain = await createSite()
    await expect(plain.createForm({ definition })).rejects.toThrow()
    const { id } = await plain.createForm()
    expect((await plain.request('POST', `/forms/${id}/files`, undefined, { raw: 'x', headers: { 'content-type': 'application/octet-stream' } })).status).toBe(404)
    expect(plain.config.collections.some(({ slug }) => slug === 'form-files')).toBe(false)
  }, 30_000)
})
