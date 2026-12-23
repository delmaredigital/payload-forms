import { beforeAll, describe, expect, it } from 'vitest'
import type { FormDefinition } from '../../src/index.js'
import { createSite, orAgain, type Site } from './fixture.js'

/*
 * Payload writes back the whole document that it read when someone began to
 * save. What the server or a colleague wrote in between must survive that.
 */

let site: Site
/** Runs inside the next update, after Payload has read the document and before it writes. */
let during: (() => Promise<unknown>) | undefined
beforeAll(async () => {
  const between = (collection: any) => ({ ...collection, hooks: { ...collection.hooks, beforeChange: [...(collection.hooks?.beforeChange ?? []), async ({ data, operation }: any) => { const run = during; if (operation === 'update' && run) { during = undefined; await run() } return data }] } })
  site = await createSite({ submissions: { rateLimit: false }, overrides: { responses: between, deliveries: between } } as never)
  site.payload.sendEmail = (async () => undefined) as never
})
const definition = (max = 5): FormDefinition => ({ places: { max, waitingList: true }, pages: [{ id: 'p', questions: [{ id: 'email', type: 'email', label: 'Email', required: true }] }] })
const all = async (collection: string, where: object = {}) => (await site.payload.find({ collection, where, pagination: false, sort: 'createdAt', showHiddenFields: true, overrideAccess: true } as never)).docs as any[]
const editor = () => ({ as: site.tokens.editor })
const patch = async (id: string, data: object) => { expect((await orAgain(() => site.request('PATCH', `/form-responses/${id}`, data, editor()), ({ status }) => status === 200)).status).toBe(200) }
const sent = async (form: unknown, count = 1) => {
  for (let i = 0; i < count; i++) expect((await site.submit(form, { answers: { email: `a${i}@example.com` } })).body.ok).toBe(true)
  return all('form-responses', { form: { equals: form } })
}

describe('saving a response', () => {
  it('doesn’t give a place back that was just canceled, or cancel one that was just given', async () => {
    const { id } = await site.createForm({ definition: definition(1) })
    const [first, second] = await sent(id, 2)
    expect([first.booking, second.booking]).toEqual(['confirmed', 'waiting'])
    const place = (response: string, wanted: string) => site.request('POST', `/form-responses/${response}/place`, { booking: wanted }, editor())
    during = () => place(first.id, 'canceled')
    await patch(first.id, { note: 'Called' })
    during = () => place(second.id, 'confirmed')
    await patch(second.id, { note: 'Called too' })
    expect((await all('form-responses', { form: { equals: id } })).map(({ booking, note }) => [booking, note])).toEqual([['canceled', 'Called'], ['confirmed', 'Called too']])
  })

  it('doesn’t bring back work that is done', async () => {
    const { id } = await site.createForm({ definition: definition() })
    const [response] = await sent(id)
    const set = (data: object) => site.payload.db.updateOne({ collection: 'form-responses', id: response.id, data } as never)
    await set({ state: 'accepted', turn: 'x', todo: { files: [], followUps: [] }, later: [{ id: 'l' }] })
    during = () => set({ state: null, turn: null, todo: null, later: null })
    await patch(response.id, { status: 'open' })
    const [after] = await all('form-responses', { form: { equals: id } })
    expect([after.state ?? null, after.turn ?? null, after.todo ?? null, after.later ?? null, after.status]).toEqual([null, null, null, null, 'open'])
  })

  it('keeps the status that something else has set, unless this changes it', async () => {
    const { id } = await site.createForm({ definition: definition() })
    const [response] = await sent(id)
    const set = (status: string) => site.payload.db.updateOne({ collection: 'form-responses', id: response.id, data: { status } } as never)
    during = () => set('done')
    await patch(response.id, { note: 'Called' })
    expect((await all('form-responses', { form: { equals: id } }))[0]).toMatchObject({ status: 'done', note: 'Called' })
    during = () => set('new')
    await patch(response.id, { status: 'open' })
    expect((await all('form-responses', { form: { equals: id } }))[0].status).toBe('open')
  })
})

describe('a follow-up', () => {
  it('isn’t sent again because code of the site saved something about it', async () => {
    const { id } = await site.createForm({ definition: definition(), followUps: [{ id: 'f', type: 'email', to: { question: 'email' }, subject: 'Hi', message: 'Hi' }] })
    await sent(id)
    const [delivery] = await all('form-deliveries', { form: { equals: id } })
    const direct = (collection: string, own: { id: unknown }, data: object) => site.payload.db.updateOne({ collection, id: own.id, data } as never)
    const update = (collection: string, own: { id: unknown }, data: object) => orAgain(() => site.payload.update({ collection, id: own.id, data, overrideAccess: true } as never))
    during = () => direct('form-deliveries', delivery, { status: 'failed', attempts: 4, tries: 9 })
    await update('form-deliveries', delivery, { followUp: delivery.followUp })
    expect((await all('form-deliveries', { form: { equals: id } }))[0]).toMatchObject({ status: 'failed', attempts: 4, tries: 9 })
    // Asking for another try still works.
    await update('form-deliveries', delivery, { status: 'waiting' })
    expect((await all('form-deliveries', { form: { equals: id } }))[0]).toMatchObject({ status: 'waiting', tries: 9 })
  })
})
