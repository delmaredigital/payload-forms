import { randomBytes } from 'node:crypto'
import type { Field } from 'payload'

let last = 0
let count = 0
/**
 * A UUID (version 7) that sorts by when it was made. Unlike the numbers some
 * databases give out, it is never used again after a document is deleted, so
 * unfinished work can't end up at a newer document.
 */
export function newId(): string {
  const now = Math.max(Date.now(), last)
  count = now === last ? count + 1 : 0
  // The counter has 12 bits. When they are used up, borrow the next millisecond.
  if (count > 0xfff) { last = now + 1; count = 0 } else last = now
  const bytes = randomBytes(16)
  bytes.writeUIntBE(last, 0, 6)
  bytes.writeUInt16BE(0x7000 | count, 6)
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

export const idField: Field = { name: 'id', type: 'text', required: true, defaultValue: () => newId(), admin: { hidden: true } }
