import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatMoney } from '../core/index.js'
import { localeTag } from '../core/util.js'
import type { FormContext } from './fields.js'
import { paymentTexts } from './paymentTexts.js'
import type { PaymentStart, PaymentToMake } from './returning.js'
import { Screen } from './stage.js'
import { createTexts } from './texts.js'

/** Where they pay. Stripe’s page can't be shown inside another one. */
function leave(url: string) {
  if (!/^https?:\/\//.test(url)) return
  if (window.top === window.self) return location.assign(url)
  // Browsers only allow this right after a click. The button is there for the rest.
  try { window.top!.location.href = url } catch { /* see above */ }
}

/** How long to wait before asking again, in seconds. After that, there is a button. */
const WAITS = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 8, 8, 10, 10, 15, 15, 20, 20, 30, 30, 60, 60]
/** When to say that it takes longer. From then on, the server asks the payment service itself. */
const SLOW = 10

export interface PaymentViewProps {
  start: PaymentStart
  url: string
  context: FormContext
  /** The site's own words. */
  messages?: Record<string, string>
  /** The thank-you page. */
  done: ReactNode
  /** The page for someone on the waiting list. */
  waiting: ReactNode
  /** Goes back to the answers. Not when this tab no longer has them. */
  onChange?: () => void
  /** They said that they paid, and now the server knows whether it's true. */
  onKnown: () => void
  /** The server knows nothing about it. */
  onGone: () => void
  /** There is nothing left to wait for. */
  onSettled: (payment: PaymentToMake) => void
  /** Only shows where they would pay, and goes on from there. */
  pretend?: () => void
}

export function PaymentView({ messages, ...props }: PaymentViewProps) {
  const texts = useMemo(() => createTexts({ ...paymentTexts, ...messages }), [messages])
  const context = { ...props.context, texts }
  return props.pretend ? <Pretend {...props} context={context} pretend={props.pretend} /> : <Paying {...props} context={context} />
}

function Pretend({ start: { status }, context, pretend }: Pick<PaymentViewProps, 'start' | 'context'> & { pretend: () => void }) {
  const { texts, locale } = context
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { root.current?.focus() }, [])
  const amount = status ? formatMoney(status.amount, status.currency, locale) : ''
  return <div role="status"><Screen screen={{}} title={texts('payPretendTitle', { amount })} message={texts('payPretendMessage')} context={context} focusRef={root} action={<button type="button" className="pf__button" onClick={pretend}>{texts('next')}</button>} /></div>
}

function Paying({ start, url, context, done, waiting, onChange, onKnown, onGone, onSettled }: Omit<PaymentViewProps, 'messages' | 'pretend'>) {
  const { texts, locale } = context
  const [status, setStatus] = useState(start.status)
  const [mode, setMode] = useState<'leaving' | 'checking' | 'slow' | 'failed' | 'idle'>(start.leaving && start.status?.url ? 'leaving' : start.status && !start.returned ? 'idle' : 'checking')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const told = useRef({ onKnown, onGone, onSettled })
  told.current = { onKnown, onGone, onSettled }

  const ask = useCallback(async (more: { pay?: true; stop?: true; check?: true } = {}): Promise<PaymentToMake | 'gone'> => {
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
  const from = useRef(0)
  /** Whether they come from the payment page, which says that they paid. It isn't proof, so we wait until the server knows. */
  const expected = useRef(Boolean(start.returned))
  useEffect(() => {
    if (round === 0 && mode !== 'checking') return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async (tries: number) => {
      try {
        const check = expected.current && tries >= SLOW
        const found = await ask(check ? { check } : {})
        if (stopped) return
        if (expected.current && (found === 'gone' || found.state !== 'unpaid' || check)) { expected.current = false; told.current.onKnown() }
        if (!take(found)) return
        if (!expected.current) return setMode('idle')
      } catch (error) {
        if (stopped) return
        // Either the server couldn't find out, or we couldn't reach it.
        if (tries >= SLOW || !expected.current) setMode(expected.current && !(error instanceof TypeError) ? 'slow' : 'failed')
      }
      if (expected.current && tries < WAITS.length) timer = setTimeout(() => void next(tries + 1), WAITS[tries]! * 1000)
    }
    void next(from.current)
    return () => { stopped = true; clearTimeout(timer) }
  // Only when someone asks for it.
  }, [round, ask, take])
  const checkAgain = () => { from.current = SLOW; setMode('checking'); look((count) => count + 1) }

  useEffect(() => {
    if (start.leaving && start.status?.url) leave(start.status.url)
    // They pressed "Back" on the payment page, and the browser shows this page as they left it.
    const back = (event: PageTransitionEvent) => { if (event.persisted) { from.current = 0; setBusy(false); setMode('checking'); look((count) => count + 1) } }
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [start])

  const { state, amount = 0, currency = '', place, closed, tooSmall, heldUntil, url: page } = status ?? {}
  const shown = mode === 'idle' ? `${state}:${place}:${closed}:${tooSmall}` : mode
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
    if (tooSmall) return screen(texts('payTooSmallTitle'), texts('payTooSmallMessage', { amount: money }), change)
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
