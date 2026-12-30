import { Render, type Config } from '@puckeditor/core'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'
import { createFormBlock } from '../../src/puck/index.js'
import { createSite, type Site } from './fixture.js'

type Integration = { name: string; blocks: string[]; resolve(data: object, context: { payload: Payload }): Promise<{ content: any[] }> }
const integrations = (site: Site) => (site.payload.config.custom.puckServerIntegrations ?? []) as Integration[]
const page = (...content: unknown[]) => ({ root: { props: {} }, content })
const Form = (form: unknown, more = {}) => ({ type: 'Form', props: { id: 'x', form, ...more } })

let site: Site
beforeAll(async () => { site = await createSite() }, 30_000)

describe('the part for payload-puck', () => {
  it('puts published forms into their blocks, also inside others, and changes nothing else', async () => {
    const { id } = await site.createForm({ title: 'Only for the team' })
    const { id: draft } = await site.createForm({ _status: 'draft' })
    const integration = integrations(site)[0]!
    expect(integration).toMatchObject({ name: 'payload-forms', blocks: ['Form'] })
    const data = page(Form({ id }), { type: 'Section', props: { id: 's', content: [Form({ id })] } }, Form({ id: draft }), Form(null), { type: 'Text', props: { id: 't', form: { id } } })
    const before = structuredClone(data)
    const result = await integration.resolve(data, { payload: site.payload })
    const loaded = { form: { id, definition: { pages: expect.any(Array) } }, seal: expect.any(String) }
    expect(result.content[0].props).toMatchObject({ form: { id }, loaded })
    expect(result.content[1].props.content).toMatchObject([{ props: { loaded } }])
    for (const index of [2, 3, 4]) expect(result.content[index]).toEqual(data.content[index])
    expect(JSON.stringify(result)).not.toContain('Only for the team')
    expect(data).toEqual(before)
  })

  it('sends the form along with the page, unless someone changed it or put it into another block', async () => {
    const definition = { pages: [{ id: 'p', questions: [{ id: 'n', type: 'shortText', label: 'Your name' }] }] }
    const [{ id }, { id: other }] = [await site.createForm({ definition }), await site.createForm()]
    // As it is after other integrations have copied the page.
    const result = JSON.parse(JSON.stringify(await integrations(site)[0]!.resolve(page(Form({ id })), { payload: site.payload })))
    const config = { components: { Form: createFormBlock() } } as unknown as Config
    const html = (change: (props: any) => void) => {
      const data = structuredClone(result)
      change(data.content[0].props)
      return renderToString(createElement(Render, { config, data }))
    }
    expect(html(() => {})).toContain('Your name')
    expect(html(({ loaded }) => { loaded.form.definition.pages[0].questions[0].label = 'Your password' })).not.toMatch(/Your (name|password)/)
    expect(html((props) => { props.form.id = other })).not.toContain('Your name')
  })

  it('says which collections a cached page depends on, also if no form can be shown', async () => {
    const [here, renamed] = [site, await createSite({ slugs: { forms: 'surveys' }, choiceSources: ['now', 'later'].map((name) => ({ name, collection: 'customers', places: () => null })) })]
    const of = async (from: Site) => { const slugs: string[] = []; await integrations(from)[0]!.resolve(page(Form({ id: 999_999 })), { payload: from.payload, dependsOn: (...more: string[]) => slugs.push(...more) } as never); return slugs }
    expect(await of(here)).toEqual(['forms'])
    expect(await of(renamed)).toEqual(['surveys', 'customers'])
  }, 30_000)

  it('throws away what a page has stored in place of a form', async () => {
    const { id: draft } = await site.createForm({ _status: 'draft' })
    const fake = { id: draft, version: 1, definition: { pages: [] } }
    const { content } = await integrations(site)[0]!.resolve(page(Form({ id: draft }, { loaded: fake })), { payload: site.payload })
    expect(content[0].props).toEqual({ id: 'x', form: { id: draft } })
  })

  it('takes another name for the block, and stays out of the way when it is not wanted', async () => {
    const [named, off, limited] = await Promise.all([createSite({ puckBlock: 'SignUp' }), createSite({ puckBlock: false }), createSite({ access: { respond: () => true } })])
    expect(integrations(named)[0]!.blocks).toEqual(['SignUp'])
    expect(integrations(off)).toEqual([])
    // Only the API asks who may open a form.
    expect(integrations(limited)).toEqual([])
  }, 30_000)
})
