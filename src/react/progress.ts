/**
 * Tells the server how far this visit got, for the form's insights: that it was
 * opened, that someone started, and which pages they reached. Each only once,
 * and nothing about who it is. It never waits, and nothing that goes wrong here
 * reaches the form.
 */
export function createProgress() {
  const told = new Set<string>()
  let last: string | undefined
  const first = (what: string) => !told.has(what) && Boolean(told.add(what))
  return (url: string, version: number, { started, page }: { started?: boolean; page?: string }): void => {
    const opened = first('opened')
    const starts = Boolean(started) && first('started')
    const reached = page !== undefined && first(`page:${page}`)
    if (!opened && !starts && !reached) return
    // Where they came from, because a rule can skip pages.
    const body = { version, ...(opened && { opened }), ...(starts && { started }), ...(reached && { page, ...(last !== undefined && { from: last }) }) }
    if (reached) last = page
    try {
      // Goes on when the visitor leaves the page right now.
      fetch(url, { method: 'POST', keepalive: true, priority: 'low', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {})
    } catch { /* see above */ }
  }
}
