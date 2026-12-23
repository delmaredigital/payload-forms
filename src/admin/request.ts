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
  const errors = (body as { errors?: { message?: string; data?: { errors?: { message?: string; path?: string; label?: unknown }[] } }[] } | undefined)?.errors
  // The plugin's own say what is wrong. Of others, such as "This field is required.", nobody could tell which field it is.
  const named = ({ message, path, label }: { message?: string; path?: string; label?: unknown }) =>
    (message && path && !['definition', 'followUps', 'extensions'].includes(path) ? `${typeof label === 'string' && label ? label : path}: ${message}` : message)
  return errors?.flatMap(({ message, data }) => data?.errors?.map(named) ?? [message]).filter(Boolean).join(' ') || undefined
}
