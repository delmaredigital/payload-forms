import type { AnswerError, QuestionType } from './types.js'
import { isRecord, isStorable } from './util.js'

/** What visitors may send. Nothing in here can run in a browser or on a computer by opening it. */
export const FILE_KINDS = {
  image: { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic' },
  pdf: { pdf: 'application/pdf' },
  document: {
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf', txt: 'text/plain',
  },
  spreadsheet: { xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ods: 'application/vnd.oasis.opendocument.spreadsheet', csv: 'text/csv' },
} as const satisfies Record<string, Record<string, string>>
export type FileKind = keyof typeof FILE_KINDS
export const MAX_FILES = 10

export interface FileSettings { kinds?: FileKind[]; maxFiles?: number }
/** One file of an answer. In the browser `id` is a private token, in a stored response it is the id of the file. */
export interface FileAnswer { id: string | number; name: string; size: number; type: string }

const kindsOf = ({ kinds }: FileSettings) => (kinds?.length ? kinds : (Object.keys(FILE_KINDS) as FileKind[]))
/** The endings a question accepts, without the dot. */
export const fileEndings = (settings: FileSettings = {}): string[] => kindsOf(settings).flatMap((kind) => Object.keys(FILE_KINDS[kind]))
export const fileEnding = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? ''
/** The type a file is stored as. It comes from the ending, never from what the browser says. */
export const fileType = (ending: string): string | undefined => {
  for (const types of Object.values(FILE_KINDS) as Record<string, string>[]) if (Object.hasOwn(types, ending)) return types[ending]
}
/** What is wrong with a file before it is sent, if anything. */
export function checkFile({ name, size }: { name: string; size: number }, settings: FileSettings = {}, maxBytes?: number): AnswerError | undefined {
  const endings = fileEndings(settings)
  if (!endings.includes(fileEnding(name))) return { code: 'fileType', limit: endings.filter((ending) => ending !== 'jpeg').join(', ') }
  if (!size) return { code: 'fileEmpty' }
  if (maxBytes !== undefined && size > maxBytes) return { code: 'fileTooLarge', limit: maxBytes < 1e6 ? Math.max(Math.floor(maxBytes / 1e4), 1) / 100 : Math.floor(maxBytes / 1e5) / 10 }
}
export const isUploading = (value: unknown): boolean => isRecord(value) && typeof value.pending === 'string'

export const fileQuestion: QuestionType<FileAnswer[], FileSettings> = {
  name: 'file', kind: 'other',
  settings: {
    kinds: (value) => (Array.isArray(value) && value.length > 0 && value.every((kind) => typeof kind === 'string' && Object.hasOwn(FILE_KINDS, kind)) ? undefined : `must be a list of ${Object.keys(FILE_KINDS).join(', ')}`),
    maxFiles: (value) => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_FILES ? undefined : `must be a whole number from 1 to ${MAX_FILES}`),
  },
  parse: (value, settings) => {
    if (!Array.isArray(value) || !value.length) return { error: { code: 'invalid' } }
    if (value.some(isUploading)) return { error: { code: 'fileUploading' } }
    const limit = settings.maxFiles ?? 1
    if (value.length > limit) return { error: { code: 'tooManyFiles', limit } }
    const files: FileAnswer[] = []
    for (const file of value as unknown[]) {
      if (!isRecord(file) || !(typeof file.id === 'number' || (typeof file.id === 'string' && /^[\w-]{1,64}$/.test(file.id)))
        || typeof file.name !== 'string' || !isStorable(file.name) || typeof file.size !== 'number' || !(file.size > 0)) return { error: { code: 'invalid' } }
      // Names can hide their real ending with invisible or reversing characters.
      const name = file.name.replace(/[\p{Cc}\p{Cf}/\\]/gu, '').trim()
      const ending = fileEnding(name)
      if (!fileEndings(settings).includes(ending)) return { error: { code: 'invalid' } }
      files.push({ id: file.id, name: name.length > 150 ? `${name.slice(0, 140)}….${ending}` : name, size: file.size, type: fileType(ending)! })
    }
    return { value: files }
  },
  format: (value) => value.map(({ name }) => name).join(', '),
}
