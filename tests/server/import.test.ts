import { expect, it } from 'vitest'
import { fromFormBuilder, getFormsInPage, validateDefinition, validateFollowUps } from '../../src/index.js'
import { createSite } from './fixture.js'

const lexical = (...children: object[]) => ({ root: { type: 'root', children } })
const p = (...children: object[]) => ({ type: 'paragraph', children })
const text = (value: string, format = 0) => ({ type: 'text', text: value, format })
const old = {
  title: 'Contact', submitButtonLabel: 'Send it', confirmationType: 'message',
  confirmationMessage: lexical(p(text('Thanks! See '), { type: 'link', fields: { url: 'https://example.com' }, children: [text('our site')] }), p(text('Bye', 1))),
  fields: [
    { blockType: 'message', message: lexical(p(text('About you')), p(text('Tell us more.'))) },
    { blockType: 'text', name: 'full name', label: 'Name', required: true, width: 50, defaultValue: 'x' },
    { blockType: 'email', name: 'email', label: 'Email', required: true },
    { blockType: 'select', name: 'topic', label: 'Topic', options: [{ label: 'Sales', value: 'sales!' }, { label: 'Other', value: 'sales?' }] },
    { blockType: 'country', name: 'country', label: 'Country' },
    { blockType: 'upload', name: 'cv', label: 'CV' },
  ],
  emails: [
    { emailTo: 'Team <team@example.com>, two@example.com', bcc: 'boss@example.com', replyTo: '{{email}}', subject: 'From {{full name}}', message: lexical(p(text('{{*:table}}'))) },
    { emailTo: '{{email}}', emailFrom: 'x@example.com', subject: 'Thanks', message: lexical(p(text('Hi {{full name}} {{cv}}'))) },
  ],
}

it('turns a form of the official plugin into one that can be published', () => {
  const { title, definition, followUps, notes } = fromFormBuilder(old)
  expect(title).toBe('Contact')
  expect(validateDefinition(definition)).toEqual([])
  expect(validateFollowUps(followUps, definition)).toEqual([])
  expect(definition.pages[0]!.questions).toEqual([
    { id: 'question-1', type: 'statement', label: 'About you', help: 'Tell us more.', settings: { size: 'small' } },
    { id: 'full-name', type: 'shortText', label: 'Name', required: true, width: 'half' },
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'topic', type: 'dropdown', label: 'Topic', settings: { choices: [{ id: 'sales', label: 'Sales' }, { id: 'sales-2', label: 'Other' }] } },
    { id: 'country', type: 'shortText', label: 'Country' },
  ])
  expect(definition.confirmation).toEqual({ message: 'Thanks! See [our site](https://example.com)\n\n**Bye**' })
  expect(followUps).toEqual([
    { id: 'email-1', type: 'email', to: { addresses: ['team@example.com', 'two@example.com'] }, replyTo: 'email', subject: 'From {{full-name}}', message: '{{answers}}' },
    { id: 'email-1-copy-1', type: 'email', to: { addresses: ['boss@example.com'] }, replyTo: 'email', subject: 'From {{full-name}}', message: '{{answers}}' },
    { id: 'email-2', type: 'email', to: { question: 'email' }, subject: 'Thanks', message: 'Hi {{full-name}}' },
  ])
  expect(notes).toEqual([expect.stringContaining('no longer starts with a value'), expect.stringContaining('It was “country”'), expect.stringContaining('file uploads are not supported'), expect.stringContaining('had copies'), expect.stringContaining('its own sender')])
})

it('never throws, whatever it gets', () => {
  for (const input of [null, 'x', {}, { fields: [null, 3, {}], emails: [null, {}] }, { fields: [{ blockType: 'select', options: 'x' }], confirmationMessage: { root: 4 }, confirmationType: 'redirect', redirect: { url: 'javascript:1' } }]) {
    expect(JSON.stringify(fromFormBuilder(input).definition)).not.toContain('javascript:')
  }
})

it('loads the forms a page uses, and only live ones', async () => {
  const site = await createSite()
  const [open, draft] = [await site.createForm(), await site.createForm({ _status: 'draft' })]
  const block = (id: unknown) => ({ type: 'Form', props: { form: { id } } })
  const forms = await getFormsInPage(site.payload, { content: [block(open.id), { type: 'Columns', props: { left: [block(draft.id), block('nope'), block({})] } }], zones: { x: [block(open.id), null] } })
  expect(Object.keys(forms)).toEqual([String(open.id)])
}, 30_000)
