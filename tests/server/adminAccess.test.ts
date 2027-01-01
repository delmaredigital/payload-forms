import type { Plugin } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'
import { createSite, definition, key, type Site } from './fixture.js'

/** Customers and staff in one collection. `access.admin` there says who gets into the admin panel, as Payload itself reads it. */
const oneCollection: Plugin = (config) => ({ ...config, collections: config.collections!.map((collection) => (collection.slug !== 'users' ? collection : {
  ...collection, fields: [...collection.fields, { name: 'customer', type: 'checkbox' as const }],
  access: { ...collection.access, admin: async ({ req }) => (req.user as { customer?: boolean } | null)?.customer !== true },
})) })

describe('a site with customers and staff in one collection', () => {
  let site: Site
  let customer: string
  const answers = { email: 'ada@example.com', diet: 'none' }
  beforeAll(async () => {
    site = await createSite({ submissions: { rateLimit: false } }, { plugins: [oneCollection] })
    const data = { email: 'shopper@example.com', password: 'test-password' }
    await site.payload.create({ collection: 'users', data: { ...data, customer: true }, overrideAccess: true } as never)
    customer = (await site.payload.login({ collection: 'users', data } as never) as { token: string }).token
  })

  it('keeps customers out of forms, responses and everything around them', async () => {
    const { id } = await site.createForm()
    expect((await site.submit(id, { answers })).status).toBe(200)
    const { docs: [response] } = await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never) as unknown as { docs: { id: number | string }[] }
    const calls: [string, string, unknown?][] = [
      ['GET', '/forms'], ['GET', `/forms/${id}`], ['POST', '/forms', { title: 'x', definition }], ['PATCH', `/forms/${id}`, { title: 'x' }], ['GET', `/forms/versions?where[parent][equals]=${id}`],
      ['GET', '/form-versions'], ['GET', '/form-responses'], ['GET', `/form-responses/${response!.id}`], ['PATCH', `/form-responses/${response!.id}`, { status: 'done' }], ['GET', '/form-deliveries'],
      ['GET', `/forms/${id}/insights`], ['DELETE', `/form-responses/${response!.id}`], ['DELETE', `/forms/${id}`],
    ]
    for (const [method, path, body] of calls) expect([method, path, (await site.request(method, path, body, { as: customer })).status]).toEqual([method, path, 403])
    expect((await site.text(`/forms/${id}/export`, customer)).status).toBe(404)
    // They can still fill in a form, like everyone else.
    expect((await site.request('POST', `/forms/${id}/submit`, { version: 1, key: key(), answers }, { as: customer })).status).toBe(200)
  })
  it('lets staff work as before', async () => {
    const { id } = await site.createForm()
    await site.submit(id, { answers })
    const as = site.tokens.editor
    expect((await site.request('PATCH', `/forms/${id}`, { title: 'Newer' }, { as })).status).toBe(200)
    expect((await site.request('GET', `/form-responses?where[form][equals]=${id}`, undefined, { as })).body.totalDocs).toBe(1)
    expect((await site.text(`/forms/${id}/export`, as)).status).toBe(200)
  })
  it('doesn’t let another collection in, whatever its own rule says', async () => {
    const open = await createSite({}, { plugins: [(config) => ({ ...config, collections: config.collections!.map((collection) => (collection.slug === 'customers' ? { ...collection, access: { ...collection.access, admin: () => true } } : collection)) })] })
    expect((await open.request('GET', '/forms', undefined, { as: open.tokens.customer })).status).toBe(403)
  })
})
