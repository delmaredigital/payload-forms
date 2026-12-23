import { headersWithCors, type PayloadRequest } from 'payload'

export const reply = (req: PayloadRequest, body: object, status: number) =>
  Response.json(body, { status, headers: headersWithCors({ headers: new Headers({ 'Cache-Control': 'no-store' }), req }) })

/** Reads the body up to a limit, whatever its Content-Length says. */
export async function readBytes(req: PayloadRequest, maxBytes: number): Promise<Buffer | 'tooLarge'> {
  const reader = req.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return 'tooLarge'
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}
export async function readJson(req: PayloadRequest, maxBytes: number): Promise<unknown> {
  const bytes = await readBytes(req, maxBytes)
  if (bytes === 'tooLarge') return bytes
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    return undefined
  }
}
