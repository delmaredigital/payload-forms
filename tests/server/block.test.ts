import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { deleteForms, formBlock, getFormsInPage } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

let site: Site
beforeAll(async () => {
  site = await createSite({}, { collections: [{
    slug: 'pages', access: { read: () => true },
    fields: [{ name: 'layout', type: 'blocks', blocks: [formBlock(), { slug: 'columns', fields: [{ name: 'left', type: 'blocks', blocks: [formBlock({ slug: 'signUp' })] }] }] }],
  }] })
}, 30_000)
const save = (layout: unknown, id?: unknown) => site.request(id ? 'PATCH' : 'POST', `/pages${id ? `/${id}` : ''}?depth=0`, { layout }, { as: site.tokens.editor })

describe('the block for Payload’s own pages', () => {
  it('gives a page only the id of its form, however deep it is read and whoever asks', async () => {
    const { id: form } = await site.createForm({ title: 'Only for the team' })
    const { status, body } = await save([{ blockType: 'form', form }, { blockType: 'columns', left: [{ blockType: 'signUp', form }] }])
    expect(status).toBe(201)
    const { id } = body.doc
    for (const as of [undefined, site.tokens.customer, site.tokens.editor]) {
      const page = await site.request('GET', `/pages/${id}?depth=3`, undefined, { as })
      expect(page.body.layout).toMatchObject([{ form }, { left: [{ form }] }])
      expect(JSON.stringify(page.body)).not.toContain('Only for the team')
    }
    // Most sites read their pages like this.
    const page = await site.payload.findByID({ collection: 'pages' as never, id, depth: 3, overrideAccess: true }) as unknown as { layout: unknown }
    expect(page.layout).toMatchObject([{ form }, { left: [{ form }] }])
  })

  it('needs a form, and doesn’t keep anyone from saving a page whose form was unpublished since', async () => {
    const { id: form } = await site.createForm()
    const { body } = await save([{ blockType: 'form', form }])
    expect((await save([{ blockType: 'form' }])).status).toBe(400)
    expect((await save([{ blockType: 'form', form: { no: 'id' } }])).status).toBe(400)
    await site.payload.update({ collection: 'forms', id: form, data: { _status: 'draft' }, overrideAccess: true } as never)
    expect((await save([{ blockType: 'form', form }], body.doc.id)).status).toBe(200)
  })

  it('doesn’t stop anyone from deleting a form that pages use', async () => {
    const [{ id: one }, { id: two }] = [await site.createForm(), await site.createForm()]
    expect((await site.submit(one, { answers: { email: 'ada@example.com', diet: 'none' } })).status).toBe(200)
    const { body } = await save([{ blockType: 'form', form: one }, { blockType: 'form', form: two }])
    await deleteForms(site.payload, { where: { id: { equals: one } } })
    expect((await site.request('DELETE', `/forms/${two}`, undefined, { as: site.tokens.editor })).status).toBe(200)
    const page = await site.request('GET', `/pages/${body.doc.id}`)
    expect(page.status).toBe(200)
    expect(Object.keys(await getFormsInPage(site.payload, page.body))).toEqual([])
  })

  it('leaves the names of the collections alone in GraphQL', async () => {
    // It comes with @payloadcms/next.
    const near = createRequire(createRequire(process.env.PAYLOAD_MAJOR === '4' ? new URL('../../compat/payload-4/package.json', import.meta.url) : import.meta.url).resolve('@payloadcms/next/routes'))
    const { configToSchema } = await import(near.resolve('@payloadcms/graphql'))
    // Throws when two types have the same name.
    const { schema } = configToSchema(site.config)
    expect(Object.keys(schema.getType('Form').getFields())).toContain('definition')
    expect(Object.keys(schema.getType('EmbeddedForm').getFields())).toContain('form')
    expect(schema.getType('EmbeddedSignUp')).toBeTruthy()
  })

  it('finds the forms of a page, also inside other blocks and in rich text', async () => {
    const [one, two, three, draft] = [await site.createForm(), await site.createForm(), await site.createForm(), await site.createForm({ _status: 'draft' })].map(({ id }) => id)
    const page = {
      layout: [{ blockType: 'form', form: one }, { blockType: 'columns', left: [{ blockType: 'form', form: { id: two, title: 'Read some other way' } }] }, { blockType: 'form', form: draft }, { blockType: 'form', form: null }],
      text: { root: { children: [{ type: 'block', fields: { blockType: 'form', form: three } }] } },
      // Another kind of block, which happens to have a field of the same name.
      other: [{ blockType: 'quote', form }, { type: 'Form', form }],
    }
    expect(Object.keys(await getFormsInPage(site.payload, page)).sort()).toEqual([one, two, three].map(String).sort())
    expect(Object.keys(await getFormsInPage(site.payload, [{ blockType: 'signUp', form: one }, { blockType: 'form', form: two }], { block: 'signUp' }))).toEqual([String(one)])
  })
})
const form = 'not-this-one'
