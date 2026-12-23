import { randomBytes } from 'node:crypto'
import type { CollectionConfig, Field, Payload, PayloadRequest } from 'payload'
import { fileEndings, fileType, type AnswerError, type Answers, type FileAnswer, type FileSettings, type FormDefinition } from '../core/index.js'
import { idField } from './ids.js'
import type { FormsContext } from './options.js'
import { withoutAuthors } from './payloads.js'
import { updateIf } from './updateIf.js'
import { onlyChanges } from './updates.js'

type Id = number | string
interface FileDoc { id: Id; token: string; question: string; filename: string; filesize: number; mimeType: string }

/** Below what Vercel lets through. */
export const DEFAULT_FILE_BYTES = 4_000_000
/** Files nobody sent the form with are deleted after this. */
const ABANDONED_HOURS = 24

export const maxFileBytes = ({ options }: FormsContext): number | undefined =>
  (options.uploads ? (options.uploads === true ? undefined : options.uploads.maxBytes) ?? DEFAULT_FILE_BYTES : undefined)

const startsWith = (data: Buffer, ...bytes: number[]) => bytes.every((byte, index) => data[index] === byte)
const zip = (data: Buffer) => startsWith(data, 0x50, 0x4b, 0x03, 0x04)
const oldOffice = (data: Buffer) => startsWith(data, 0xd0, 0xcf, 0x11, 0xe0)
const plainText = (data: Buffer) => !data.includes(0)
const CONTENT: Record<string, (data: Buffer) => boolean> = {
  jpg: (data) => startsWith(data, 0xff, 0xd8, 0xff), jpeg: (data) => startsWith(data, 0xff, 0xd8, 0xff),
  png: (data) => startsWith(data, 0x89, 0x50, 0x4e, 0x47), gif: (data) => /^GIF8[79]a/.test(data.toString('latin1', 0, 6)),
  webp: (data) => data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP',
  heic: (data) => /^ftyp(hei[cxms]|hev[cxms]|mif1|msf1)/.test(data.toString('latin1', 4, 12)),
  pdf: (data) => data.subarray(0, 1024).includes('%PDF-'), rtf: (data) => data.toString('latin1', 0, 5) === '{\\rtf',
  docx: zip, xlsx: zip, odt: zip, ods: zip, doc: oldOffice, xls: oldOffice, txt: plainText, csv: plainText,
}
/** Whether the content is what the ending promises. */
export const contentFits = (ending: string, data: Buffer): boolean => Object.hasOwn(CONTENT, ending) && CONTENT[ending]!(data)

export function fileCollection({ slugs, options }: FormsContext, access: CollectionConfig['access']): CollectionConfig {
  const { staticDir } = options.uploads === true || !options.uploads ? {} as { staticDir?: string } : options.uploads
  return {
    slug: slugs.files,
    labels: { singular: 'Form file', plural: 'Form files' },
    admin: { hidden: true },
    access,
    versions: false,
    ...withoutAuthors,
    upload: {
      ...(staticDir && { staticDir }), crop: false, focalPoint: false, pasteURL: false,
      // Strangers sent these. A browser should save them and never open them on the site's own address.
      modifyResponseHeaders: ({ headers }) => {
        headers.set('Content-Disposition', 'attachment')
        headers.set('X-Content-Type-Options', 'nosniff')
        headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
        headers.set('Cache-Control', 'private, no-store')
        return headers
      },
    },
    fields: [
      idField,
      { name: 'form', type: 'relationship', relationTo: slugs.forms, index: true },
      { name: 'question', type: 'text', required: true },
      // Set when only some people may see the answer it belongs to.
      ...onlyChanges<Field>({ name: 'restricted', type: 'checkbox', defaultValue: false }),
      // Known only to the browser that sent the file, so nobody else can use it in a response.
      { name: 'token', type: 'text', required: true, index: true, hidden: true },
      // Empty until the form is sent.
      ...onlyChanges<Field>({ name: 'response', type: 'relationship', relationTo: slugs.responses, index: true }),
    ],
    endpoints: [{
      // The address of a file depends on where the site keeps files, so responses link here.
      path: '/:id/open', method: 'get',
      handler: async (req) => {
        const doc = req.user && await req.payload.findByID({ collection: slugs.files, id: String(req.routeParams?.id), depth: 0, disableErrors: true, req, overrideAccess: false }) as unknown as { url?: string } | null
        return doc?.url ? new Response(null, { status: 302, headers: { Location: doc.url, 'Cache-Control': 'no-store' } }) : new Response('Not found', { status: 404 })
      },
    }],
  }
}

/** Whether a form already holds as many files as may wait for someone to send it. */
export async function tooManyWaiting({ slugs, options }: FormsContext, req: PayloadRequest, form: Id): Promise<boolean> {
  const { maxWaiting = 1000 } = typeof options.uploads === 'object' ? options.uploads : {}
  // Visitors cannot read files. Only their number is used.
  const { totalDocs } = await req.payload.count({ collection: slugs.files, where: { and: [{ form: { equals: form } }, { response: { exists: false } }] }, overrideAccess: true, req })
  return totalDocs >= maxWaiting
}

/** Keeps a checked file until the form is sent. Returns the token that stands for it. */
export async function storeFile({ slugs }: FormsContext, req: PayloadRequest, { form, question, restricted = false, ending, data }: { form: Id; question: string; restricted?: boolean; ending: string; data: Buffer }): Promise<string> {
  const token = randomBytes(24).toString('base64url')
  await req.payload.create({
    collection: slugs.files, depth: 0, data: { form, question, restricted, token } as never,
    // The name can't be guessed and says nothing about the visitor.
    file: { data, size: data.byteLength, mimetype: fileType(ending)!, name: `${randomBytes(16).toString('hex')}.${ending}` },
    // Nobody may create files directly. This is the checked way in.
    overrideAccess: true, req,
  })
  return token
}

/** Replaces the tokens in the answers with the stored files, or says which question lost its file. */
export async function findFiles({ slugs }: FormsContext, req: PayloadRequest, form: Id, definition: FormDefinition, answers: Answers, hidden: readonly string[]): Promise<{ answers: Answers; files: Id[]; /** Those only some people may open. */ restricted?: Id[]; errors?: Record<string, AnswerError> }> {
  const asked = definition.pages.flatMap(({ questions }) => questions).filter(({ id, type }) => type === 'file' && Object.hasOwn(answers, id))
  if (!asked.length) return { answers, files: [] }
  const tokens = asked.flatMap(({ id }) => (answers[id] as FileAnswer[]).map((file) => String(file.id)))
  const { docs } = await req.payload.find({
    collection: slugs.files, depth: 0, pagination: false, limit: tokens.length, showHiddenFields: true,
    where: { and: [{ token: { in: tokens } }, { form: { equals: form } }, { response: { exists: false } },
      // Not one that could be deleted as abandoned in the same moment.
      { createdAt: { greater_than: new Date(Date.now() - (ABANDONED_HOURS - 1) * 3_600_000).toISOString() } }] },
    // Visitors cannot read files. Only those whose token they know are used.
    overrideAccess: true, req,
  })
  const found = new Map((docs as unknown as FileDoc[]).map((doc) => [doc.token, doc]))
  const errors: Record<string, AnswerError> = {}
  const next = { ...answers }
  const files: Id[] = []
  const restricted: Id[] = []
  for (const { id, settings } of asked) {
    next[id] = (answers[id] as FileAnswer[]).flatMap(({ id: token, name }): FileAnswer[] => {
      const doc = found.get(String(token))
      const ending = doc?.filename.split('.').at(-1)
      if (!doc || doc.question !== id || !fileEndings(settings as FileSettings).includes(ending!) || !name.toLowerCase().endsWith(`.${ending}`)) {
        errors[id] = { code: 'fileMissing' }
        return []
      }
      // Each file once, also when the same token is sent twice.
      found.delete(String(token))
      files.push(doc.id)
      if (hidden.includes(id)) restricted.push(doc.id)
      return [{ id: doc.id, name, size: doc.filesize, type: doc.mimeType }]
    })
  }
  return { answers: next, files, ...(restricted.length && { restricted }), ...(Object.keys(errors).length && { errors }) }
}

/** Makes the files part of a response, and may be repeated. False when one of them already belongs to another. */
export async function attachFiles({ slugs }: FormsContext, payload: Payload, response: Id, { files, restricted }: { files: Id[]; restricted?: Id[] }, req?: PayloadRequest): Promise<boolean> {
  // In one order for everyone, so two transactions can't wait for each other.
  for (const id of [...files].sort()) {
    if (await updateIf(payload, slugs.files, { and: [{ id: { equals: id } }, { response: { exists: false } }] }, { response, ...(restricted?.includes(id) && { restricted: true }) }, req)) continue
    // Nobody may read files directly. Only whether this one is already where it belongs is used.
    const { totalDocs } = await payload.count({ collection: slugs.files, where: { and: [{ id: { equals: id } }, { response: { equals: response } }] }, overrideAccess: true, req })
    if (!totalDocs) return false
  }
  return true
}

export async function deleteAbandonedFiles({ slugs, options }: FormsContext, payload: Payload): Promise<void> {
  if (!options.uploads) return
  await payload.delete({
    collection: slugs.files, depth: 0, overrideAccess: true,
    where: { and: [{ response: { exists: false } }, { createdAt: { less_than: new Date(Date.now() - ABANDONED_HOURS * 3_600_000).toISOString() } }] },
  })
}
