export type Result<T> = { ok: true; data: T } | { ok: false; status?: number; message?: string }
export interface Request {
  <T = unknown>(path: string, method?: string, body?: object): Promise<Result<T>>
  url: (path: string) => string
}

/** Calls the site's own API as the signed-in user. Never throws. */
export function createRequest(base: string): Request {
  const url = (path: string) => base.replace(/\/$/, '') + path
  const request = async (path: string, method = 'GET', body?: object) => {
    try {
      const response = await fetch(url(path), { method, credentials: 'include', ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
      const data = await response.json().catch(() => undefined)
      return response.ok ? { ok: true as const, data } : { ok: false as const, status: response.status, message: errorOf(data) }
    } catch { return { ok: false as const, message: 'Check your connection.' } }
  }
  return Object.assign(request as Request, { url })
}

/** Payload's error messages, the ones about a field included. */
function errorOf(body: unknown): string | undefined {
  const errors = (body as { errors?: { message?: string; data?: { errors?: { message?: string }[] } }[] } | undefined)?.errors
  return errors?.flatMap(({ message, data }) => data?.errors?.map((error) => error.message) ?? [message]).filter(Boolean).join(' ') || undefined
}
