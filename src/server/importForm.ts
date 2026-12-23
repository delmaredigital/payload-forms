import type { Payload } from 'payload'
import { FILE_KINDS, isRecord, isSafeUrl, MAX_FILES, validateDefinition, type FileKind, type FileSettings, type FollowUp, type FormDefinition, type Question } from '../core/index.js'
import { RESERVED_IDS } from '../core/util.js'
import { maxFileBytes } from './files.js'
import { contextOf } from './plugin.js'

export interface ImportedForm {
  title: string
  definition: FormDefinition
  followUps: FollowUp[]
  /** What needs a look, because it has no exact match. */
  notes: string[]
}

type Doc = Record<string, any>
const PAGE = 'page-1'
const FORMAT = { bold: 1, italic: 2 }

/** Rich text (Lexical, or the older Slate) as the simple formatting this plugin uses. */
export function richTextToText(value: unknown): string {
  const inline = (input: unknown): string => {
    if (!isRecord(input)) return ''
    const node: Doc = input
    if (typeof node.text === 'string') {
      const format = typeof node.format === 'number' ? node.format : 0
      const mark = format & FORMAT.bold || node.bold ? '**' : format & FORMAT.italic || node.italic ? '*' : ''
      const [, before, text, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(node.text)!
      return text && mark ? `${before}${mark}${text}${mark}${after}` : node.text
    }
    if (node.type === 'linebreak') return '\n'
    const inner = (Array.isArray(node.children) ? node.children : []).map(inline).join('')
    const url = node.fields?.url ?? node.url
    return (node.type === 'link' || node.type === 'autolink') && typeof url === 'string' && isSafeUrl(url) && inner.trim() ? `[${inner.replace(/\*+/g, '')}](${url})` : inner
  }
  const block = (input: unknown): string[] => {
    if (!isRecord(input)) return []
    const node: Doc = input
    const children = Array.isArray(node.children) ? node.children : []
    if (['list', 'ul', 'ol'].includes(node.type)) return [children.map((item) => `- ${inline(item).trim()}`).join('\n')]
    return [inline(node).trim()]
  }
  const root = isRecord(value) && isRecord(value.root) ? value.root.children : value
  return (Array.isArray(root) ? root : []).flatMap(block).filter(Boolean).join('\n\n')
}

const TYPES: Record<string, string> = { text: 'shortText', textarea: 'longText', email: 'email', number: 'number', date: 'date', checkbox: 'checkbox', select: 'dropdown', radio: 'radio', upload: 'file' }

const KINDS: Record<FileKind, string> = { image: 'images', pdf: 'PDFs', document: 'documents', spreadsheet: 'spreadsheets' }
const inWords = (words: string[]) => [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' and ')
const megabytes = (bytes: number) => `${Math.max(Math.round(bytes / 1e5), 1) / 10} MB`

/** The settings of a file question for an upload field, and what is different now. Without `settings`, none of its files can be sent here. */
function fileSettings(field: Doc, maxBytes: number): { settings?: FileSettings; changes: string[] } {
  const wanted = (Array.isArray(field.mimeTypes) ? field.mimeTypes : []).flatMap((row: unknown) => (isRecord(row) && typeof row.mimeType === 'string' && row.mimeType.trim() ? [row.mimeType.trim()] : []))
  // As the old plugin compares them: by how they start.
  const fits = (type: string, one: string) => type.startsWith(one.replace('*', ''))
  const known = Object.entries(FILE_KINDS).map(([kind, types]) => ({ kind: kind as FileKind, types: Object.values(types) as string[] }))
  const used = wanted.length ? known.filter(({ types }) => types.some((type) => wanted.some((one) => fits(type, one)))) : known
  if (!used.length) return { changes: [`was left out: files can’t be ${inWords(wanted)} here.`] }
  const names = inWords(used.map(({ kind }) => KINDS[kind]))
  const same = wanted.length > 0 && used.every(({ types }) => types.every((type) => wanted.some((one) => fits(type, one)))) && wanted.every((one) => used.some(({ types }) => types.some((type) => fits(type, one))))
  return {
    settings: { ...(used.length < known.length && { kinds: used.map(({ kind }) => kind) }), ...(field.multiple === true && { maxFiles: MAX_FILES }) },
    changes: [
      ...(same ? [] : [`took ${wanted.length ? inWords(wanted) : 'any file'}. Now it takes ${names}.`]),
      ...(field.multiple === true ? [`took any number of files. Now it takes up to ${MAX_FILES}.`] : []),
      ...(Number(field.maxFileSize) > 0 && Number(field.maxFileSize) !== maxBytes ? [`took files up to ${megabytes(Number(field.maxFileSize))}. Now it’s ${megabytes(maxBytes)}, as set in \`uploads.maxBytes\` for all forms.`] : []),
    ],
  }
}

/**
 * Turns a form of Payload's own form builder plugin into one of this plugin:
 *
 * ```ts
 * const { title, definition, followUps, notes } = fromFormBuilder(oldForm, { payload })
 * await payload.create({ collection: 'forms', draft: true, data: { title, definition, followUps } })
 * ```
 *
 * Read the old form with `depth: 0`, and in the language you want to keep.
 * `payload` tells whether this site takes files. Without it, upload fields are left out.
 */
export function fromFormBuilder(doc: unknown, { payload }: { payload?: Payload } = {}): ImportedForm {
  const maxBytes = payload && maxFileBytes(contextOf(payload))
  const form: Doc = isRecord(doc) ? doc : {}
  const notes: string[] = []
  const taken = new Set<string>([PAGE])
  const toId = (raw: unknown, fallback: string, used: Set<string>) => {
    const base = String(raw ?? '').normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 50) || fallback
    let id = base
    for (let count = 2; used.has(id.toLowerCase()) || RESERVED_IDS.has(id); count++) id = `${base}-${count}`
    used.add(id.toLowerCase())
    return id
  }
  const ids = new Map<string, string>()
  const questions = (Array.isArray(form.fields) ? form.fields : []).flatMap((field: Doc, index: number): Question[] => {
    if (!isRecord(field)) return []
    const { blockType, name } = field
    const label = String(field.label || name || `Question ${index + 1}`)
    const id = toId(name, `question-${index + 1}`, taken)
    if (typeof name === 'string') ids.set(name, id)
    if (blockType === 'message') return [{ id, type: 'statement', label: ' ', help: richTextToText(field.message), settings: { size: 'small' } }]
    const files = blockType === 'upload' && maxBytes !== undefined ? fileSettings(field, maxBytes) : undefined
    if (blockType === 'payment' || (blockType === 'upload' && !files?.settings)) {
      notes.push(...(files?.changes ?? [`was left out: ${blockType === 'payment' ? 'payments are not supported' : payload ? 'this site takes no files. Turn on `uploads` to bring it along' : 'give `payload` to `fromFormBuilder` to bring it along'}.`]).map((change) => `“${label}” ${change}`))
      ids.delete(name as string)
      return []
    }
    if (files) notes.push(...files.changes.map((change) => `“${label}” ${change}`))
    let type = TYPES[blockType as string]
    if (!type) {
      type = 'shortText'
      notes.push(`“${label}” is now a short text. It was “${blockType}”.`)
    }
    const question: Question = { id, type, label, ...(field.required === true && { required: true }), ...(Number(field.width) > 0 && Number(field.width) <= 50 && { width: 'half' as const }) }
    if (files?.settings && Object.keys(files.settings).length) question.settings = { ...files.settings }
    if (type === 'dropdown' || type === 'radio') {
      const used = new Set<string>()
      question.settings = { choices: (Array.isArray(field.options) ? field.options : []).filter(isRecord).map((option: Doc, at: number) => ({ id: toId(option.value, `choice-${at + 1}`, used), label: String(option.label || option.value || `Choice ${at + 1}`) })) }
    }
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== '' && field.defaultValue !== false) notes.push(`“${label}” no longer starts with a value.`)
    return [question]
  })
  // A block of text has no heading. Its first line becomes one, because a heading can't be empty.
  for (const question of questions) {
    if (question.type !== 'statement') continue
    const [first = '', ...rest] = String(question.help ?? '').split('\n')
    question.label = first.replace(/\*+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^- /, '').trim() || 'Text'
    const help = rest.join('\n').trim()
    if (help) question.help = help
    else delete question.help
  }

  const redirect = form.confirmationType === 'redirect' ? form.redirect?.url : undefined
  if (form.confirmationType === 'redirect') notes.push(redirect ? 'The form used to redirect after sending. The thank-you page now has a button to that address.' : 'The form used to redirect to a page of your site. Set the button of the thank-you page.')
  const message = form.confirmationType === 'redirect' ? '' : richTextToText(form.confirmationMessage)
  const definition: FormDefinition = {
    pages: [{ id: PAGE, questions }],
    ...(form.submitButtonLabel && { submitLabel: String(form.submitButtonLabel) }),
    ...((message || (typeof redirect === 'string' && isSafeUrl(redirect))) && { confirmation: { ...(message && { message }), ...(typeof redirect === 'string' && isSafeUrl(redirect) && { button: 'Continue', url: redirect }) } }),
  }

  const fill = (text: string) => text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, name: string) => (name === '*' || name === '*:table' ? '{{answers}}' : ids.has(name) ? `{{${ids.get(name)}}}` : ''))
  const only = (text: unknown) => /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(String(text ?? '').trim())?.[1]
  const followUps = (Array.isArray(form.emails) ? form.emails : []).filter(isRecord).flatMap((email: Doc, index: number): FollowUp[] => {
    const field = only(email.emailTo)
    const question = field && ids.get(field)
    const replyTo = ids.get(only(email.replyTo) ?? '')
    // "Name <address>" becomes the address.
    const addressesIn = (list: unknown) => String(list ?? '').split(/[,;]/).map((address) => (/<([^<>]+)>/.exec(address)?.[1] ?? address).trim()).filter((address) => address && !address.includes('{{'))
    const copies = [...addressesIn(email.cc), ...addressesIn(email.bcc)]
    if (copies.length) notes.push(`Email ${index + 1} had copies (cc or bcc). Each is now an email of its own, so nobody sees the other addresses.`)
    if (email.emailFrom) notes.push(`Email ${index + 1} had its own sender. Set the sender with \`followUps.from\` instead.`)
    const content = { subject: fill(String(email.subject || 'You have a new response')), message: fill(richTextToText(email.message)).trim() || '{{answers}}', ...(replyTo && { replyTo }) }
    return [
      { id: `email-${index + 1}`, type: 'email', to: question ? { question } : { addresses: addressesIn(email.emailTo) }, ...content },
      ...copies.map((address, at): FollowUp => ({ id: `email-${index + 1}-copy-${at + 1}`, type: 'email', to: { addresses: [address] }, ...content })),
    ]
  })
  notes.push(...validateDefinition(definition).map(({ message }) => message))
  return { title: String(form.title || 'Imported form'), definition, followUps, notes }
}
