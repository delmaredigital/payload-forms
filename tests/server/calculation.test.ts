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
