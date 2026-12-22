import { isRecord, isSafeUrl, validateDefinition, type FollowUp, type FormDefinition, type Question } from '../core/index.js'
import { RESERVED_IDS } from '../core/util.js'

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

const TYPES: Record<string, string> = { text: 'shortText', textarea: 'longText', email: 'email', number: 'number', date: 'date', checkbox: 'checkbox', select: 'dropdown', radio: 'radio' }

/**
 * Turns a form of Payload's own form builder plugin into one of this plugin:
 *
 * ```ts
 * const { title, definition, followUps, notes } = fromFormBuilder(oldForm)
 * await payload.create({ collection: 'forms', draft: true, data: { title, definition, followUps } })
 * ```
 *
 * Read the old form with `depth: 0`, and in the language you want to keep.
 */
export function fromFormBuilder(doc: unknown): ImportedForm {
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
    if (blockType === 'payment' || blockType === 'upload') {
      notes.push(`“${label}” was left out: ${blockType === 'payment' ? 'payments' : 'file uploads'} are not supported.`)
      ids.delete(name as string)
      return []
    }
    let type = TYPES[blockType as string]
    if (!type) {
      type = 'shortText'
      notes.push(`“${label}” is now a short text. It was “${blockType}”.`)
    }
    const question: Question = { id, type, label, ...(field.required === true && { required: true }), ...(Number(field.width) > 0 && Number(field.width) <= 50 && { width: 'half' as const }) }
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
