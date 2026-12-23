import { beforeAll, expect, it, vi } from 'vitest'
import type { FormDefinition } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

const definition: FormDefinition = { pages: [{ id: 'p', questions: [
  { id: 'email', type: 'email', label: 'Email' },
  { id: 'course', type: 'radio', label: 'Course', settings: { choices: [{ id: 'bread', label: 'Bread' }] } },
  { id: 'people', type: 'number', label: 'People', settings: { min: 1 } },
  { id: 'total', type: 'calculation', label: 'Total', settings: { currency: 'USD', parts: [{ question: 'course', values: { bread: 45 }, times: 'people' }] } },
  { id: 'score', type: 'calculation', label: 'Score', hidden: true, settings: { parts: [{ question: 'people' }] } },
  { id: 'terms', type: 'shortText', label: 'Who pays?', required: true, showWhen: { match: 'all', conditions: [{ question: 'total', operator: 'atLeast', value: 90 }] } },
] }] }
const mail = vi.fn(async (_: any) => undefined)
let site: Site
beforeAll(async () => { site = await createSite(); site.payload.sendEmail = mail as never })

it('works the total out itself, uses it for rules, and passes it on', async () => {
  const { id } = await site.createForm({ definition, followUps: [{ id: 'f', type: 'email', to: { question: 'email' }, subject: 'Your total', message: 'You pay {{total}}.' }] })
  expect((await site.submit(id, { answers: { email: 'a@example.com', course: 'bread', people: 2, total: 1 } })).body.answers).toEqual({ terms: { code: 'required' } })
  expect((await site.submit(id, { answers: { email: 'a@example.com', course: 'bread', people: 2, total: 1, terms: 'Me' } })).body).toEqual({ ok: true })
  const { docs: [response] } = await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never) as { docs: any[] }
  expect(response.answers).toMatchObject({ total: 90, score: 2 })
  await vi.waitFor(() => expect(mail).toHaveBeenCalled())
  expect(mail.mock.lastCall![0].text).toContain('You pay $90.00.')
  expect((await site.text(`/forms/${id}/export`, site.tokens.editor)).body).toContain('90')
})

it('doesn’t publish a result that tells what is restricted', async () => {
  const restricted: FormDefinition = { pages: [{ ...definition.pages[0]!, questions: definition.pages[0]!.questions.map((question) => (question.id === 'people' ? { ...question, restricted: true } : question)) }] }
  await expect(site.createForm({ definition: restricted })).rejects.toThrow()
})

it('keeps back a result that tells what became restricted after someone opened the form', async () => {
  const open = await createSite({ access: { readRestricted: () => false } })
  const ill = { id: 'ill', type: 'radio', label: 'Ill?', settings: { choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } }
  const { id } = await open.createForm({ definition: { pages: [{ id: 'p', questions: [ill, { id: 'points', type: 'calculation', label: 'Points', settings: { parts: [{ question: 'ill', values: { yes: 70707 } }] } }, { id: 'double', type: 'calculation', label: 'Double', settings: { parts: [{ question: 'points', each: 2 }] } }] }] } })
  await open.payload.update({ collection: 'forms', id, data: { definition: { pages: [{ id: 'p', questions: [{ ...ill, restricted: true }] }] }, _status: 'published' }, overrideAccess: true } as never)
  expect((await open.submit(id, { version: 1, answers: { ill: 'yes' } })).status).toBe(200)
  const { body: { docs: [response] } } = await open.request('GET', '/form-responses', undefined, { as: open.tokens.editor })
  expect(response.answers).toEqual({})
  expect(response.withheld.sort()).toEqual(['double', 'ill', 'points'])
  // What each choice is worth is part of the form. What came out isn’t.
  expect(JSON.stringify({ ...response, version: 1 })).not.toMatch(/70707|141414/)
})

it('refuses more than it can add up, instead of leaving the total out', async () => {
  const { id } = await site.createForm({ definition })
  expect((await site.submit(id, { answers: { course: 'bread', people: 1e12 } })).body).toMatchObject({ error: 'invalidAnswers', answers: { total: { code: 'invalid' } } })
})
