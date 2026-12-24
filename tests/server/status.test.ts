import { describe, expect, it } from 'vitest'
import { getLiveForm } from '../../src/index.js'
import { createSite, relabeled } from './fixture.js'

const intro = { name: 'intro', type: 'text', localized: true } as const
const languages = { plugins: [(config: any) => ({ ...config, localization: { locales: ['en', 'de'], defaultLocale: 'en', fallback: true } })] }

/** What the builder sends. */
const publishing = 'depth=0&draft=false', saving = 'depth=0&draft=true&builder=true'

// Payload 4 keeps `_status` for each language as soon as one field of a collection is translated.
describe.each([
  ['a site with one language', {}, {}],
  ['a site with several languages', {}, languages],
  ['a site that translates a field of its forms', { overrides: { forms: (forms: any) => ({ ...forms, fields: [...forms.fields, intro] }) } }, languages],
])('%s', (name, options, more) => {
  const several = name !== 'a site with one language', translated = name.includes('translates')
  const codes = several ? ['en', 'de'] : ['en']
  const start = async () => {
    const site = await createSite(options as never, more)
    const as = site.tokens.editor
    const { id } = (await site.request('POST', `/forms?draft=true&depth=0&start=true`, { title: 'Sign up', definition: relabeled('One'), _status: 'draft' }, { as })).body.doc
    const patch = async (query: string, body: object) => {
      const { status, body: reply } = await site.request('PATCH', `/forms/${id}?${query}`, body, { as })
      expect(status, JSON.stringify(reply)).toBe(200)
      return reply.doc
    }
    /** In every language: what visitors get, and what the list of the forms says. */
    const live = async () => {
      const labels = new Set<unknown>(), statuses = new Set<unknown>()
      for (const locale of codes) {
        const req = { payload: site.payload, locale } as never
        labels.add((await getLiveForm(site.payload, id, { req }))?.definition.pages[0]!.questions[0]!.label)
        const { docs } = await site.payload.find({ collection: 'forms', where: { _status: { equals: 'published' } }, locale, overrideAccess: true } as never)
        statuses.add(docs.length)
      }
      expect(labels.size).toBe(1)
      expect([...statuses]).toEqual([[...labels][0] ? 1 : 0])
      return [...labels][0]
    }
    return { ...site, id, patch, live, as }
  }

  it.each(codes)('publishes, keeps a draft apart and unpublishes from %s', async (locale) => {
    const { patch, live, submit, id } = await start(), at = several ? `&locale=${locale}` : ''
    expect(await live()).toBeUndefined()
    await patch(publishing + at, { title: 'Sign up', definition: relabeled('Two'), _status: 'published' })
    expect(await live()).toBe('Two')
    expect((await submit(id, { answers: { email: 'a@example.com', diet: 'none' } })).status).toBe(200)

    await patch(saving + at, { definition: relabeled('Three'), _status: 'draft' })
    expect(await live()).toBe('Two')

    await patch(publishing + at, { _status: 'draft' })
    expect(await live()).toBeUndefined()
    expect((await submit(id, { answers: { email: 'b@example.com', diet: 'none' } })).status).toBe(404)
  })

  it('publishes through the Local API', async () => {
    const { payload, id, live } = await start()
    for (const locale of codes) {
      await payload.update({ collection: 'forms', id, data: { definition: relabeled(`From ${locale}`), _status: 'published' }, locale, overrideAccess: true } as never)
      expect(await live()).toBe(`From ${locale}`)
      await payload.update({ collection: 'forms', where: { id: { equals: id } }, data: { _status: 'draft' }, locale, overrideAccess: true } as never)
      expect(await live()).toBeUndefined()
    }
    const { id: other } = await payload.create({ collection: 'forms', data: { title: 'Other', definition: relabeled('Other'), _status: 'published' }, overrideAccess: true, ...(several && { locale: 'de' }) } as never) as { id: number }
    for (const locale of codes) expect(await getLiveForm(payload, other, { req: { payload, locale } as never })).toBeDefined()
  })

  it('restores a version', async () => {
    const { request, payload, patch, live, id, as } = await start()
    await patch(publishing, { definition: relabeled('Two'), _status: 'published' })
    await patch(publishing, { definition: relabeled('Three'), _status: 'published' })
    const { docs } = await payload.findVersions({ collection: 'forms', where: { parent: { equals: id } }, sort: 'createdAt', locale: 'en', overrideAccess: true } as never)
    const two = docs.find(({ version }: any) => version.definition.pages[0].questions[0].label === 'Two')!
    expect((await request('POST', `/forms/versions/${two.id}?draft=true`, undefined, { as })).status).toBe(200)
    expect(await live()).toBe('Three')
    expect((await request('POST', `/forms/versions/${two.id}`, undefined, { as })).status).toBe(200)
    expect(await live()).toBe('Two')
  })

  it('restores a version that differs only in its settings', async () => {
    const { request, payload, patch, id, as } = await start()
    // Hooks that run after it still know what the request is about.
    let restoring: unknown
    payload.collections.forms!.config.hooks.afterChange.push(({ req }: any) => { restoring = req.context.isRestoringVersion })
    await patch(publishing, { keepDays: 30, _status: 'published' })
    await patch(publishing, { keepDays: 60, _status: 'published' })
    const { docs } = await payload.findVersions({ collection: 'forms', where: { parent: { equals: id } }, sort: 'createdAt', overrideAccess: true } as never)
    const before = docs.find(({ version }: any) => version.keepDays === 30)!
    expect((await request('POST', `/forms/versions/${before.id}`, undefined, { as })).status).toBe(200)
    expect(restoring).toBe(true)
    const { docs: published } = await payload.find({ collection: 'form-versions', where: { form: { equals: id } }, overrideAccess: true } as never)
    expect(published).toMatchObject([{ number: 1, keepDays: 30, definition: { pages: [{ id: 'p1' }] } }])
  })

  it.runIf(translated)('keeps the texts of the other language', async () => {
    const { payload, patch, id } = await start()
    await patch(`${saving}&locale=de`, { intro: 'Hallo', _status: 'draft' })
    await patch(`${publishing}&locale=en`, { intro: 'Hello', _status: 'published' })
    await patch(`${saving}&locale=en`, { intro: 'Hello again', _status: 'draft' })
    await patch(`${publishing}&locale=en`, { _status: 'draft' })
    expect(await payload.findByID({ collection: 'forms', id, locale: 'all', draft: true, overrideAccess: true } as never)).toMatchObject({ intro: { de: 'Hallo', en: 'Hello again' } })
  })
})
