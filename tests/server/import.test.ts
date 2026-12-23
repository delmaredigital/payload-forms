import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { fromFormBuilder, getFormsInPage, validateDefinition, validateFollowUps } from '../../src/index.js'
import { createSite, type Site } from './fixture.js'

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
  expect(notes).toEqual([expect.stringContaining('no longer starts with a value'), expect.stringContaining('It was “country”'), '“CV” was left out: give `payload` to `fromFormBuilder` to bring it along.', expect.stringContaining('had copies'), expect.stringContaining('its own sender')])
})

describe('upload fields', () => {
  const upload = (more: object = {}) => ({ blockType: 'upload', name: 'cv', label: 'CV', uploadCollection: 'media', ...more })
  const types = (...list: string[]) => ({ mimeTypes: list.map((mimeType, at) => ({ id: String(at), mimeType })) })
  let site: Site
  beforeAll(async () => { site = await createSite({ uploads: { maxBytes: 2_000_000, staticDir: mkdtempSync(join(tmpdir(), 'form-files-')) } }) })
  const move = (more?: object) => { const { definition, notes } = fromFormBuilder({ ...old, fields: [upload(more)], emails: [] }, { payload: site.payload }); return { question: definition.pages[0]!.questions[0], notes } }

  it('become file questions that take the same files', () => {
    expect(move({ ...types('application/pdf', 'image/*'), required: true, width: 50, maxFileSize: 2_000_000 })).toEqual({ question: { id: 'cv', type: 'file', label: 'CV', required: true, width: 'half', settings: { kinds: ['image', 'pdf'] } }, notes: [] })
    expect(move({ ...types('application/pdf'), multiple: true })).toEqual({ question: { id: 'cv', type: 'file', label: 'CV', settings: { kinds: ['pdf'], maxFiles: 10 } }, notes: ['“CV” took any number of files. Now it takes up to 10.'] })
  })

  it('say what they take now when that is not the same', () => {
    expect(move()).toEqual({ question: { id: 'cv', type: 'file', label: 'CV' }, notes: ['“CV” took any file. Now it takes images, PDFs, documents and spreadsheets.'] })
    expect(move({ ...types('image/png', 'video/mp4'), maxFileSize: 10_485_760 })).toEqual({
      question: { id: 'cv', type: 'file', label: 'CV', settings: { kinds: ['image'] } },
      notes: ['“CV” took image/png and video/mp4. Now it takes images.', '“CV” took files up to 10.5 MB. Now it’s 2 MB, as set in `uploads.maxBytes` for all forms.'],
    })
    expect(move(types('video/*'))).toMatchObject({ question: undefined, notes: { 0: '“CV” was left out: files can’t be video/* here.' } })
    expect(move({ mimeTypes: [null, {}, { mimeType: ' ' }], maxFileSize: 'x' }).question).toEqual({ id: 'cv', type: 'file', label: 'CV' })
  })

  it('can be published and answered, and stay in the emails', async () => {
    const { definition, followUps, notes } = fromFormBuilder(old, { payload: site.payload })
    expect(followUps.at(-1)).toMatchObject({ message: 'Hi {{full-name}} {{cv}}' })
    expect(notes).toContainEqual(expect.stringContaining('Now it takes images, PDFs'))
    const { id } = await site.createForm({ definition, followUps })
    const pdf = Buffer.from('%PDF-1.7 test')
    const { body } = await site.request('POST', `/forms/${id}/files?question=cv&ending=pdf&version=1`, undefined, { raw: pdf as never, headers: { 'content-type': 'application/octet-stream' } })
    expect(body).toEqual({ ok: true, file: expect.any(String) })
  })

  it('are left out where the site takes no files', async () => {
    const without = await createSite()
    const { definition, notes } = fromFormBuilder(old, { payload: without.payload })
    expect(definition.pages[0]!.questions.some(({ type }) => type === 'file')).toBe(false)
    expect(notes).toContain('“CV” was left out: this site takes no files. Turn on `uploads` to bring it along.')
  })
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
