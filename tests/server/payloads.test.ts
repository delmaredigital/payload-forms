import { describe, expect, it } from 'vitest'
import { createSite } from './fixture.js'

const isPayload4 = process.env.PAYLOAD_MAJOR === '4'

describe('What Payload 3 and 4 do differently', () => {
  it('never stores which signed-in visitor sent an answer', async () => {
    const { payload, request, tokens, createForm } = await createSite({ uploads: true })
    const { id } = await createForm()
    const { status } = await request('POST', `/forms/${id}/submit`, { version: 1, key: 'key-of-a-customer-1', answers: { email: 'a@example.com', diet: 'none' } }, { as: tokens.customer })
    expect(status).toBe(200)
    const { docs } = await payload.find({ collection: 'form-responses', overrideAccess: true, showHiddenFields: true } as never)
    expect(docs).toHaveLength(1)
    expect(docs[0]).not.toHaveProperty('createdBy')
    expect(docs[0]).not.toHaveProperty('updatedBy')
    // The rest of what the plugin adds is written in the name of a visitor too.
    const own = payload.config.collections.filter(({ slug }) => slug.startsWith('form-'))
    expect(own.length).toBeGreaterThan(4)
    for (const { slug, flattenedFields } of own) expect(flattenedFields.map(({ name }) => name), slug).not.toContain('createdBy')
  })

  it('keeps what only the plugin reads out of the lists, and stores it', async () => {
    const { payload } = await createSite()
    const { admin } = payload.collections.forms!.config.flattenedFields.find(({ name }) => name === 'autosaved')!
    expect(admin).toMatchObject(isPayload4 ? { disabled: { bulkEdit: true, column: true, filter: true } } : { disableBulkEdit: true, disableListColumn: true, disableListFilter: true })
    if (!isPayload4) expect(admin).not.toHaveProperty('disabled')
  })

  it.runIf(isPayload4)('tells the rules of a site which collection they are asked about', async () => {
    const asked = new Set<unknown>()
    const rule = ({ req, slug }: any) => { asked.add(slug); return req.user?.collection === 'users' }
    const { request, tokens, createForm } = await createSite({ access: { manage: rule, responses: rule } } as never)
    const { id } = await createForm(), as = tokens.editor
    for (const path of ['/forms', `/forms/${id}/insights`, '/form-responses', `/forms/${id}/responses`]) await request('GET', path, undefined, { as })
    expect((await request('PATCH', `/forms/${id}`, { title: 'New', _status: 'published' }, { as })).status).toBe(200)
    expect(asked).not.toContain(undefined)
    expect(asked).toContain('forms')
  })
})
