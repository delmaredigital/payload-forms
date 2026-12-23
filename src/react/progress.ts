/**
 * Tells the server how far this visit got, for the form's insights: that it was
 * opened, that someone started, which pages they reached, and from which ones
 * they went on. Each only once, and nothing about who it is. It never waits, and
 * nothing that goes wrong here reaches the form.
 */
export function createProgress() {
  const told = new Set<string>()
  let failed = false
  let at: string | undefined
  const first = (what: string) => !told.has(what) && Boolean(told.add(what))
  /** `order` has all pages of the form: someone who goes back hasn't got past the page they leave. */
  const tell = (url: string, version: number, order: readonly string[], { started, page }: { started?: boolean; page?: string }): void => {
    const opened = first('opened')
    const starts = Boolean(started) && first('started')
    const reached = page !== undefined && first(`reached:${page}`)
    const from = page !== undefined && at !== undefined && order.indexOf(at) < order.indexOf(page) && first(`passed:${at}`) ? at : undefined
    if (page !== undefined) at = page
    if (!opened && !starts && !reached && !from) return
    const body = { version, ...(opened && { opened }), ...(starts && { started }), ...(reached && { page }), ...(from !== undefined && { from }) }
    const fail = () => { failed = true }
    try {
      // Goes on when the visitor leaves the page right now.
      fetch(url, { method: 'POST', keepalive: true, priority: 'low', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(({ ok }) => { if (!ok) fail() }, fail)
    } catch { fail() }
  }
  /** Whether the server knows about this visit, as far as we can tell. Some browsers block such messages. */
  return { tell, isCounted: () => at !== undefined && !failed }
}
