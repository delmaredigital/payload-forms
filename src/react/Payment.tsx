import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { formatMoney } from '../core/index.js'
import { localeTag } from '../core/util.js'
import type { FormContext } from './fields.js'
import { Screen } from './stage.js'

/** How a payment stands, as the server says. `token` lets this visitor ask again. */
export interface PaymentToMake {
  token: string
  state: 'unpaid' | 'processing' | 'paid' | 'failed' | 'refunded' | 'waiting'
  amount: number
  currency: string
  /** No real money moves. */
  test?: boolean
  /** The payment page. */
  url?: string
  heldUntil?: string
  place?: 'full' | 'missing'
  closed?: true
}
/** What this tab knows about a payment before it has asked. */
export interface PaymentStart { token: string; status?: PaymentToMake; /** They are on their way to the payment page. */ leaving?: boolean; /** They come from the payment page, and it says that they paid. */ returned?: boolean }

const PARAMETER = 'pf-payment'
/** Whether this address says something about a payment for this form. Takes it off the address, so that nobody passes it on by accident. */
export function takeReturn(form: string | number): PaymentStart | undefined {
  const url = new URL(location.href)
  const given = url.searchParams.get(PARAMETER)
  // Another form on the page can be the one it is for.
  if (!given?.startsWith(`${form}.`)) return
  url.searchParams.delete(PARAMETER)
  history.replaceState(history.state, '', url)
  const [own, id, signature, paid] = given.split('.')
  return { token: [own, id, signature].join('.'), returned: paid === 'paid' }
}
/** The token in the address, for a form that would otherwise be closed. */
export const returnIn = (form: string | number): string | undefined => {
  const given = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(PARAMETER)
  return given?.startsWith(`${form}.`) ? given : undefined
}

/** Where they pay. Stripe’s page can't be shown inside another one. */
function leave(url: string) {
  if (!/^https?:\/\//.test(url)) return
  if (window.top === window.self) return location.assign(url)
  // Browsers only allow this right after a click. The button is there for the rest.
  try { window.top!.location.href = url } catch { /* see above */ }
}

/** How long to wait before asking again, in seconds. After that, there is a button. */
const WAITS = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 8, 8, 10, 10, 15, 15, 20, 20, 30, 30, 60, 60]
/** When to say that it takes longer. */
const SLOW = 10

export interface PaymentViewProps {
  start: PaymentStart
  url: string
  context: FormContext
  /** The thank-you page. */
  done: ReactNode
  /** The page for someone on the waiting list. */
  waiting: ReactNode
  /** Goes back to the answers. Not when this tab no longer has them. */
  onChange?: () => void
  /** The server knows nothing about it. */
  onGone: () => void
  /** There is nothing left to wait for. */
  onSettled: (payment: PaymentToMake) => void
}

export function PaymentView({ start, url, context, done, waiting, onChange, onGone, onSettled }: PaymentViewProps) {
  const { texts, locale } = context
  const [status, setStatus] = useState(start.status)
  const [mode, setMode] = useState<'leaving' | 'checking' | 'slow' | 'failed' | 'idle'>(start.leaving && start.status?.url ? 'leaving' : start.status && !start.returned ? 'idle' : 'checking')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const told = useRef({ onGone, onSettled })
  told.current = { onGone, onSettled }

  const ask = useCallback(async (more: { pay?: true; stop?: true } = {}): Promise<PaymentToMake | 'gone'> => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: start.token, ...more }) })
    const result = (await response.json()) as { ok: boolean; error?: string; payment?: PaymentToMake }
    if (result.ok && result.payment) return { ...result.payment, token: start.token }
    if (result.error === 'notFound') return 'gone'
    throw new Error(result.error)
  }, [url, start.token])
  /** Takes over what the server said. False when there is nothing left to show. */
  const take = useCallback((found: PaymentToMake | 'gone'): found is PaymentToMake => {
    if (found === 'gone') { told.current.onGone(); return false }
    setStatus(found)
    if (found.state === 'paid' || found.state === 'refunded' || found.state === 'processing') told.current.onSettled(found)
    return true
  }, [])

  /** Counts up to look again. */
  const [round, look] = useState(0)
  /** Whether they said at the payment page that they paid. Then it's only a matter of time. */
  const expected = useRef(Boolean(start.returned))
  useEffect(() => {
    if (round === 0 && mode !== 'checking') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async (tries: number) => {
      try {
        const found = await ask()
        if (stopped || !take(found)) return
        if (found.state !== 'unpaid' || !expected.current) return setMode('idle')
        if (tries >= SLOW) setMode('slow')
      } catch {
        if (stopped) return
        if (tries >= SLOW || !expected.current) setMode('failed')
      }
      if (expected.current && tries < WAITS.length) timer = setTimeout(() => void next(tries + 1), WAITS[tries]! * 1000)
    }
    void next(0)
    return () => { stopped = true; clearTimeout(timer) }
  // Only when someone asks for it.
  }, [round, ask, take])
  const checkAgain = () => { setMode('checking'); look((count) => count + 1) }

  useEffect(() => {
    if (start.leaving && start.status?.url) leave(start.status.url)
    // They pressed "Back" on the payment page, and the browser shows this page as they left it.
    const back = (event: PageTransitionEvent) => { if (event.persisted) { expected.current = false; setBusy(false); setMode('checking'); look((count) => count + 1) } }
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [start])

  const { state, amount = 0, currency = '', place, closed, heldUntil, url: page } = status ?? {}
  const shown = mode === 'idle' ? `${state}:${place}:${closed}` : mode
  useEffect(() => {
    root.current?.focus({ preventScroll: true })
    const top = root.current?.getBoundingClientRect().top ?? 0
    if (top < 0 || top > innerHeight * 0.7) root.current?.scrollIntoView({ block: 'center' })
  }, [shown])

  const money = formatMoney(amount, currency, locale)
  const act = async (more: { pay: true } | { stop: true }) => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      const found = await ask(more)
      if (!take(found)) return
      if ('pay' in more && found.url) { setMode('leaving'); return leave(found.url) }
      if ('stop' in more && (found.state === 'unpaid' || found.state === 'failed')) return onChange?.()
      setMode('idle')
    } catch {
      setNotice(texts(navigator.onLine === false ? 'payOffline' : 'payFailed'))
    }
    setBusy(false)
  }
  const button = (text: string, onClick: () => void, quiet = false) => <button type="button" className={`pf__button${quiet ? ' pf__button--quiet' : ''}`} aria-disabled={busy || undefined} onClick={onClick}>{text}</button>
  const change = onChange && button(texts('payChange'), () => void act({ stop: true }), true)
  const payNow = <>{button(texts('payNow', { amount: money }), () => void act({ pay: true }))}{change}</>
  const screen = (title: string, message: string, action?: ReactNode) => (
    <div role="status"><Screen screen={{}} title={title} message={message} context={context} focusRef={root} action={action} /></div>
  )
  const end = heldUntil ? new Date(heldUntil) : undefined
  const until = end?.toLocaleString(localeTag(locale), { ...(end.toDateString() !== new Date().toDateString() && { day: 'numeric', month: 'long' }), hour: 'numeric', minute: '2-digit' })
  const view = () => {
    if (mode === 'leaving') return screen(texts('payLeavingTitle'), texts('payLeavingMessage', { amount: money }), page && <a className="pf__button" href={page} target="_top">{texts('payOpen')}</a>)
    if (mode === 'failed') return screen(texts('payUnknownTitle'), texts('payUnknownMessage'), button(texts('payCheck'), checkAgain))
    if (mode === 'slow') return screen(texts('paySlowTitle'), texts('paySlowMessage'), button(texts('payCheck'), checkAgain))
    if (mode === 'checking' || !status) return screen(texts('payCheckingTitle'), texts('payCheckingMessage'))
    if (state === 'waiting') return waiting
    if (state === 'refunded') return screen(texts('payRefundedTitle'), texts('payRefundedMessage'))
    if (state === 'processing') return screen(texts('payOnItsWayTitle'), texts('payOnItsWayMessage'))
    if (state === 'paid') return place === 'missing' ? screen(texts('payNoPlaceTitle'), texts('payNoPlaceMessage', { amount: money })) : <><div ref={root} tabIndex={-1} className="pf__step">{done}</div><p className="pf__paid">{texts('payPaid', { amount: money })}</p></>
    if (closed) return screen(texts('payClosedTitle'), texts('payClosedMessage'))
    if (place === 'full') return screen(texts('payFullTitle'), texts('payFullMessage'), change)
    if (state === 'failed') return screen(texts('payFailedTitle'), texts('payFailedMessage'), payNow)
    return screen(texts('payOpenTitle'), until ? `${texts('payOpenMessage')} ${texts('payUntil', { time: until })}` : texts('payOpenMessage'), payNow)
  }
  return <>
    {view()}
    {notice && <div className="pf__notice" role="alert">{notice}</div>}
    {status?.test && state !== 'waiting' && <p className="pf__test">{texts('payTestMode')}</p>}
  </>
}
