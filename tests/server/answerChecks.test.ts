import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getLiveForm, type FollowUp } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

let site: Site
beforeAll(async () => {
  site = await createSite({
    extensions: [{
      name: 'crm', answerChecks: { plain: (value: string) => (/^[\w.@-]+$/.test(value) ? undefined : { code: 'email' }), broken: () => { throw new Error('Oops') } },
      actions: [
        { name: 'send', label: 'Send', inputs: [{ name: 'email', label: 'Email', types: ['email'], answerCheck: 'plain' }], run: async () => {} },
        { name: 'odd', label: 'Odd', inputs: [{ name: 'email', label: 'Email', answerCheck: 'broken' }], run: async () => {} },
      ],
      followUps: ({ settings }) => (settings ? [{ id: 'auto', type: 'action', action: 'send', inputs: { email: 'email' } }] : []),
    }],
    answerChecks: { short: (value: string) => (value.length < 20 ? undefined : { code: 'tooLong', limit: 20 }) },
    followUps: { actions: [{ name: 'print', label: 'Print', inputs: [{ name: 'to', label: 'To', answerCheck: 'short' }], run: async () => {} }] },
  })
})
const use = (action: string, more: object = {}, input = 'email') => [{ id: 'f', type: 'action', action, inputs: { [input]: 'email' }, ...more }] as FollowUp[]
const unusual = { answers: { email: 'jané@example.com' } }

describe('answers that are used for something', () => {
  it('have to fit it, only on forms that use it, and visitors hear about it first', async () => {
    const connected = await site.createForm({ followUps: use('crm/send') })
    const other = await site.createForm()
    const live = (await site.request('GET', `/forms/${connected.id}/live`)).body
    expect(live.checks).toEqual({ email: ['crm/plain'] })
    // Only the names: nothing about what happens afterwards.
    expect(JSON.stringify(live)).not.toContain('crm/send')
    expect(await getLiveForm(site.payload, connected.id)).toMatchObject({ checks: { email: ['crm/plain'] } })
    expect((await site.request('GET', `/forms/${other.id}/live`)).body).not.toHaveProperty('checks')
    expect((await site.submit(connected.id, unusual)).body).toEqual({ ok: false, error: 'invalidAnswers', answers: { email: { code: 'email' } } })
    expect((await site.submit(other.id, unusual)).body).toEqual({ ok: true })
  })
  it('also when an extension uses them by itself, or the site does', async () => {
    const automatic = await site.createForm({ extensions: { crm: true } })
    expect((await site.submit(automatic.id, unusual)).body.answers).toEqual({ email: { code: 'email' } })
    const own = await site.createForm({ followUps: use('print', {}, 'to') })
    expect((await site.submit(own.id, { answers: { email: 'a-long-address@example.com' } })).body.answers).toEqual({ email: { code: 'tooLong', limit: 20 } })
  })
  it('only when it happens, without telling visitors about the rule', async () => {
    const form = await site.createForm({ followUps: use('crm/send', { when: { match: 'all', conditions: [{ question: 'diet', operator: 'is', value: 'none' }] } }) })
    expect((await site.request('GET', `/forms/${form.id}/live`)).body).not.toHaveProperty('checks')
    expect((await site.submit(form.id, unusual)).body).toEqual({ ok: true })
    expect((await site.submit(form.id, { answers: { ...unusual.answers, diet: 'none' } })).body.answers).toEqual({ email: { code: 'email' } })
  })
  it('never fail because the check itself does', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const form = await site.createForm({ followUps: use('crm/odd') })
    expect((await site.submit(form.id, unusual)).body).toEqual({ ok: true })
    expect(error).toHaveBeenCalledWith(expect.stringContaining('"crm/broken" failed'))
    error.mockRestore()
  })
})
