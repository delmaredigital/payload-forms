import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type { FieldHook } from 'payload'
import { isRecord } from '../core/util.js'

/* AES-256-GCM: a stored answer can be neither read nor changed without the key. */
const keyFrom = (secret: string) => Buffer.from(hkdfSync('sha256', secret, '', 'payload-forms answers', 32))
/** Also true for answers that came back like this because the key doesn't fit. */
export const isEncrypted = (value: unknown): value is { encrypted: string } => isRecord(value) && typeof value.encrypted === 'string' && value.encrypted.startsWith('v1.')

export function encrypt(value: unknown, secret: string): { encrypted: string } {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return { encrypted: `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}` }
}
export function decrypt(value: { encrypted: string }, secret: string): unknown {
  const bytes = Buffer.from(value.encrypted.slice(3), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), bytes.subarray(0, 12)).setAuthTag(bytes.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'))
}

/** Encrypts the answers on their way into the database and reads them on the way out. */
export function encryptionHooks(own: true | string): { beforeChange: FieldHook[]; afterRead: FieldHook[] } {
  const secretOf = (payload: { secret: string }) => (own === true ? payload.secret : own)
  return {
    beforeChange: [({ value, req }) => (value === undefined || isEncrypted(value) ? value : encrypt(value, secretOf(req.payload)))],
    // Older responses, from before this was turned on, stay readable.
    afterRead: [({ value, req }) => {
      if (!isEncrypted(value)) return value
      try { return decrypt(value, secretOf(req.payload)) } catch {
        req.payload.logger.error({ msg: '[payload-forms] some answers can’t be read with the current key.' })
        return value
      }
    }],
  }
}
