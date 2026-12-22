'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { createTexts } from './texts.js'
import { PayloadForm, type FormToShow, type PayloadFormProps } from './PayloadForm.js'

const Loaded = createContext<Readonly<Record<string, FormToShow>>>({})

/** Hands forms loaded on the server to every `FormLoader` inside, so they show without waiting. */
export const FormsProvider = ({ forms, children }: { forms: Readonly<Record<string, FormToShow>>; children: ReactNode }) => <Loaded value={forms}>{children}</Loaded>

export interface FormLoaderProps extends Omit<PayloadFormProps, 'form'> {
  id: string | number
  /** Shown until the form is there. Default: an empty space of about its size. */
  loading?: ReactNode
  /** Shown when there is no such form, or it takes no responses. Default: a short message. */
  unavailable?: ReactNode
}

/** A published form by its id. It comes from a `FormsProvider`, or else from the API. */
export function FormLoader({ id, loading, unavailable, ...props }: FormLoaderProps) {
  const prepared = useContext(Loaded)[String(id)]
  const { serverURL = '', path = '/api/forms', messages } = props
  const [found, setFound] = useState<{ url: string; form?: FormToShow; failed?: 'closed' | 'other' }>()
  const url = `${serverURL}${path}/${encodeURIComponent(id)}/live`
  useEffect(() => {
    if (prepared) return
    const stop = new AbortController()
    fetch(url, { signal: stop.signal, credentials: 'include' }).then(async (response) => {
      const body = (await response.json()) as FormToShow & { error?: string }
      setFound(response.ok ? { url, form: body } : { url, failed: body.error === 'closed' ? 'closed' : 'other' })
    }).catch(() => { if (!stop.signal.aborted) setFound({ url, failed: 'other' }) })
    return () => stop.abort()
  }, [prepared, url])
  // What was found for another form must not show under this id.
  const current = found?.url === url ? found : undefined
  const form = prepared ?? current?.form
  if (form) return <PayloadForm key={`${form.id}`} {...props} form={form} />
  if (current?.failed) return unavailable ?? <p role="status">{createTexts(messages)(current.failed === 'closed' ? 'closedTitle' : 'loadFailed')}</p>
  return loading ?? <div aria-busy="true" style={{ minHeight: 320 }} />
}
