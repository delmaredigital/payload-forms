'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { returnIn } from './returning.js'
import { createTexts, textsFor, type Languages } from './texts.js'
import { SiteExtensions, SiteLanguages, type VisitorExtension } from './extensions.js'
import { fetchLive, PayloadForm, type FormToShow, type PayloadFormProps } from './PayloadForm.js'

const Loaded = createContext<Readonly<Record<string, FormToShow>>>({})

export interface FormsProviderProps {
  /** Forms loaded on the server, by id, so every `FormLoader` inside shows them without waiting. */
  forms?: Readonly<Record<string, FormToShow>>
  /** The visitor's part of your extensions, for every form inside. Once around your site is enough. Keep the list outside your component. */
  extensions?: readonly VisitorExtension[]
  /** The words of the form itself in more languages, such as `{ de, fr }`. Each form uses the ones for its `locale`. Keep the object outside your component. */
  languages?: Languages
  children: ReactNode
}
/** What all forms inside have in common. What is left out here comes from a provider further out. */
export function FormsProvider({ forms, extensions, languages, children }: FormsProviderProps) {
  const [outerForms, outerExtensions, outerLanguages] = [useContext(Loaded), useContext(SiteExtensions), useContext(SiteLanguages)]
  return <SiteLanguages value={languages ?? outerLanguages}><SiteExtensions value={extensions ?? outerExtensions}><Loaded value={forms ?? outerForms}>{children}</Loaded></SiteExtensions></SiteLanguages>
}

export interface FormLoaderProps extends Omit<PayloadFormProps, 'form'> {
  id: string | number
  /** The form with this id, if your server loaded it. Otherwise it comes from a `FormsProvider`, or from the API. */
  loaded?: FormToShow
  /** Shown until the form is there. Default: an empty space of about its size. */
  loading?: ReactNode
  /** Shown when there is no such form, or it takes no responses. Default: a short message. */
  unavailable?: ReactNode
}

export interface FormBlockProps extends Omit<FormLoaderProps, 'id' | 'loaded'> {
  /** What Payload stored in the block. It is always an id, although Payload's generated types also allow the form itself. */
  form?: string | number | { id: string | number } | null
}
/** Shows the block that `formBlock()` adds to Payload's `blocks` field and rich text. */
export function FormBlock({ form, ...props }: FormBlockProps) {
  const id = typeof form === 'object' ? form?.id : form
  return id === undefined ? null : <FormLoader {...props} id={id} />
}

/** A published form by its id. It comes from a `FormsProvider`, or else from the API. */
export function FormLoader({ id, loaded, loading, unavailable, ...props }: FormLoaderProps) {
  const provided = useContext(Loaded)[String(id)]
  const prepared = loaded ?? provided
  const { serverURL = '', path = '/api/forms', messages, locale } = props
  const site = useContext(SiteLanguages)
  const languages = props.languages ?? site
  const [found, setFound] = useState<{ url: string; form?: FormToShow; failed?: 'closed' | 'other' }>()
  const url = `${serverURL}${path}/${encodeURIComponent(id)}/live`
  useEffect(() => {
    if (prepared) return
    const stop = new AbortController()
    // Someone who comes back from paying sees how that went, also when the form has closed since.
    const payment = returnIn(id)
    fetchLive(payment ? `${url}?pf-payment=${encodeURIComponent(payment)}` : url, stop.signal).then(async (response) => {
      const body = (await response.json()) as FormToShow & { error?: string }
      setFound(response.ok ? { url, form: body } : { url, failed: body.error === 'closed' ? 'closed' : 'other' })
    }).catch(() => { if (!stop.signal.aborted) setFound({ url, failed: 'other' }) })
    return () => stop.abort()
  }, [prepared, url])
  // What was found for another form must not show under this id.
  const current = found?.url === url ? found : undefined
  const form = prepared ?? current?.form
  if (form) return <PayloadForm key={`${form.id}`} {...props} form={form} />
  if (current?.failed) return unavailable ?? <p role="status">{createTexts({ ...textsFor(languages, locale), ...messages })(current.failed === 'closed' ? 'closedTitle' : 'loadFailed')}</p>
  return loading ?? <div aria-busy="true" style={{ minHeight: 320 }} />
}
