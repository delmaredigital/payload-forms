'use client'

import { DefaultEditView, SetStepNav, useConfig, useDocumentDrawerContext, useDocumentInfo, useListDrawer } from '@payloadcms/ui'
import { useRouter } from 'next/navigation.js'
import type { ClientCollectionConfig, Data } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { Builder, withArt, type BuilderExtensions, type SaveResult } from '../builder/Builder.js'
import { TemplatePicker } from '../builder/TemplatePicker.js'
import type { Draft } from '../builder/useDraft.js'
import { defaultDesign, isRecord, type FormDefinition, type FormImage } from '../core/index.js'
import { fontStacks } from '../react/look.js'
import type { BuilderSettings } from '../server/options.js'
import { templates as builtInTemplates, type Template } from '../templates/index.js'
import { ART_PREFIX, artNames } from '../templates/templates.js'

export type { BuilderExtensions } from '../builder/Builder.js'

export interface FormBuilderProps extends BuilderExtensions {
  /** Shown before the built-in templates. */
  templates?: readonly Template[]
}

type FormDoc = Data & { id: number | string; title?: string; definition?: unknown; updatedAt: string; _status?: string; acceptingResponses?: boolean; closesAt?: string | null; template?: boolean }

const isDefinition = (value: unknown): value is FormDefinition =>
  isRecord(value) && Array.isArray(value.pages) && value.pages.length > 0 && value.pages.every((page) => isRecord(page) && Array.isArray(page.questions))

/** Payload's error messages, the ones about a field included. */
async function errorOf(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => undefined)) as { errors?: { message?: string; data?: { errors?: { message?: string }[] } }[] } | undefined
  return body?.errors?.flatMap(({ message, data }) => data?.errors?.map((error) => error.message) ?? [message]).filter(Boolean).join(' ') || undefined
}

/** The builder, as the edit view of the forms collection. */
export function FormBuilder({ templates, ...extensions }: FormBuilderProps) {
  const { config, getEntityConfig } = useConfig()
  const { id, data, collectionSlug, hasSavePermission, hasDeletePermission, hasPublishedDoc, isTrashed, setDocumentTitle } = useDocumentInfo()
  const drawer = useDocumentDrawerContext()
  const router = useRouter()
  const slug = collectionSlug!
  const settings = ((getEntityConfig({ collectionSlug: slug }) as ClientCollectionConfig | null)?.admin?.custom?.payloadForms ?? {}) as Partial<BuilderSettings>
  const { serverURL, routes } = config
  const api = formatAdminURL({ apiRoute: routes.api, path: `/${slug}`, serverURL })
  const artBase = `${routes.api}/${slug}/art/`
  const [created, setCreated] = useState<FormDoc>()
  const doc = created ?? (id === undefined ? undefined : (data as FormDoc | undefined))

  const request = useCallback((path: string, method: string, body?: object) => fetch(`${api}${path}`, {
    method, credentials: 'include', ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }), [api])
  const open = useCallback((form: FormDoc) => router.push(formatAdminURL({ adminRoute: routes.admin, path: `/collections/${slug}/${form.id}` })), [router, routes.admin, slug])

  if (!doc) {
    return (
      <Start
        slug={slug} request={request} templates={[...(templates ?? []), ...builtInTemplates]} artBase={artBase} extensions={extensions} origin={serverURL}
        // In a drawer there's no page to go to, so the builder opens in place.
        onCreated={(form) => { if (drawer?.drawerSlug) { setCreated(form); void drawer.onSave?.({ doc: form, operation: 'create', result: form }) } else open(form) }}
      />
    )
  }
  return (
    <Edit
      key={doc.id} doc={doc} request={request} settings={settings} extensions={extensions} artBase={artBase} readOnly={!hasSavePermission || isTrashed === true} hasPublished={!created && hasPublishedDoc}
      slug={slug} onTitle={setDocumentTitle} canDelete={hasDeletePermission === true && !drawer?.drawerSlug} open={open} onSaved={(form) => void drawer?.onSave?.({ doc: form, operation: 'update', result: form })}
      onDeleted={() => router.push(formatAdminURL({ adminRoute: routes.admin, path: `/collections/${slug}` }))}
    />
  )
}

type Request = (path: string, method: string, body?: object) => Promise<Response>

function Start({ slug, request, templates, artBase, extensions, origin, onCreated }: {
  slug: string; request: Request; templates: readonly Template[]; artBase: string; extensions: BuilderExtensions; origin?: string; onCreated: (form: FormDoc) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [own, setOwn] = useState<{ id: string | number; name: string; definition: FormDefinition }[]>([])
  useEffect(() => {
    let gone = false
    // Drafts too: a template is for the team, so it never has to be published.
    void request('?draft=true&depth=0&limit=100&sort=title&where[template][equals]=true', 'GET').then(async (response) => {
      if (!response.ok || gone) return
      const { docs } = (await response.json()) as { docs: FormDoc[] }
      setOwn(docs.flatMap((form) => (isDefinition(form.definition) ? [{ id: form.id, name: form.title || 'Untitled form', definition: form.definition }] : [])))
    }).catch(() => { /* The built-in templates are still there. */ })
    return () => { gone = true }
  }, [request])
  const ready = useMemo(() => templates.map((template) => ({ ...template, definition: withArt(template.definition, ART_PREFIX, artBase) })), [templates, artBase])
  const pick = async (name: string, definition: FormDefinition) => {
    setBusy(true)
    setError('')
    try {
      const response = await request('?draft=true&depth=0', 'POST', { title: name || 'Untitled form', definition, acceptingResponses: true, _status: 'draft' })
      if (!response.ok) setError((await errorOf(response)) ?? 'The form couldn’t be created. Try again.')
      else return onCreated(((await response.json()) as { doc: FormDoc }).doc)
    } catch { setError('The form couldn’t be created. Check your connection and try again.') }
    setBusy(false)
  }
  const fonts = { ...fontStacks, ...Object.fromEntries(Object.entries(extensions.fonts ?? {}).map(([name, { stack }]) => [name, stack])) }
  return (
    <>
      <SetStepNav nav={[{ label: 'Forms', url: `/collections/${slug}` }, { label: 'New form' }]} />
      <TemplatePicker templates={ready} own={own} onPick={(name, definition) => void pick(name, definition)} busy={busy} error={error} origin={origin} questionTypes={extensions.questionTypes} fonts={fonts} />
    </>
  )
}

function Edit({ doc, request, settings, extensions, artBase, readOnly, hasPublished, slug, onTitle, canDelete, open, onSaved, onDeleted }: {
  doc: FormDoc; request: Request; settings: Partial<BuilderSettings>; extensions: BuilderExtensions; artBase: string; readOnly: boolean; hasPublished: boolean
  slug: string; onTitle: (title: string) => void; canDelete: boolean; open: (form: FormDoc) => void; onSaved: (form: FormDoc) => void; onDeleted: () => void
}) {
  const { config } = useConfig()
  const { localization, serverURL } = config
  const { id } = doc
  // A form made through the API can be empty or broken. Start it over instead of failing.
  const initial = useRef<Draft>({
    title: doc.title ?? '', acceptingResponses: doc.acceptingResponses !== false, closesAt: doc.closesAt ?? null, template: doc.template === true,
    definition: isDefinition(doc.definition) ? doc.definition : { design: defaultDesign, pages: [{ id: 'page-1', questions: [] }] },
  }).current
  const updatedAt = useRef(doc.updatedAt)

  const send = useCallback(async (body: object, query: string): Promise<SaveResult> => {
    const response = await request(`/${id}?depth=0&${query}&seen=${encodeURIComponent(updatedAt.current)}`, 'PATCH', body).catch(() => undefined)
    if (!response) return { ok: false, message: 'Check your connection.' }
    if (!response.ok) return { ok: false, conflict: response.status === 409, message: await errorOf(response) }
    const { doc: saved } = (await response.json()) as { doc: FormDoc }
    updatedAt.current = saved.updatedAt
    onSaved(saved)
    return { ok: true }
  }, [id, request, onSaved])
  const save = useCallback((draft: Draft) => send({ ...draft, _status: 'draft' }, 'draft=true&builder=true'), [send])
  const publish = useCallback((draft: Draft) => send({ ...draft, _status: 'published' }, 'draft=false'), [send])
  const unpublish = useCallback(() => send({ _status: 'draft' }, 'draft=false'), [send])

  const duplicate = async () => {
    const response = await request(`/${id}/duplicate?draft=true&depth=0`, 'POST', { _status: 'draft' }).catch(() => undefined)
    if (response?.ok) open(((await response.json()) as { doc: FormDoc }).doc)
    else throw new Error('Could not duplicate the form')
  }
  const remove = async () => {
    const response = await request(`/${id}`, 'DELETE').catch(() => undefined)
    if (response?.ok) onDeleted()
    else setProblem((response && (await errorOf(response))) ?? 'The form couldn’t be deleted. Try again.')
  }
  const [problem, setProblem] = useState('')

  /* The media library */
  const collections = useMemo(() => {
    const uploads = config.collections.filter(({ upload }) => upload).map(({ slug }) => slug as string)
    return settings.media ? uploads.filter((slug) => settings.media!.includes(slug)) : uploads
  }, [config.collections, settings.media])
  const [ListDrawer, , { openDrawer, closeDrawer }] = useListDrawer({ collectionSlugs: collections as never })
  const picked = useRef<((image: FormImage) => void) | undefined>(undefined)
  const openLibrary = useCallback((onPick: (image: FormImage) => void) => { picked.current = onPick; openDrawer() }, [openDrawer])
  const onSelect: ComponentProps<typeof ListDrawer>['onSelect'] = ({ doc }) => {
    if (typeof doc?.url === 'string' && /^image\//.test(String(doc.mimeType ?? 'image/'))) {
      picked.current?.({ url: doc.url, media: doc.id as string, ...(typeof doc.alt === 'string' && doc.alt && { alt: doc.alt }), ...(typeof doc.focalX === 'number' && { focusX: doc.focalX }), ...(typeof doc.focalY === 'number' && { focusY: doc.focalY }) })
    }
    closeDrawer()
  }

  const locales = localization ? localization.locales.map((locale) => ({ code: locale.code, label: typeof locale.label === 'string' ? locale.label : locale.label?.en ?? locale.code })) : undefined
  const art = useMemo(() => artNames.map((name) => ({ name, url: `${artBase}${name}.svg` })), [artBase])
  return (
    <>
      <SetStepNav nav={[{ label: 'Forms', url: `/collections/${slug}` }, { label: doc.title || 'Untitled form' }]} />
      {problem && <p role="alert" style={{ padding: '0 24px 12px', color: 'var(--theme-error-600)' }}>{problem}</p>}
      <Builder
        {...extensions} initial={initial} published={hasPublished} changed={doc._status !== 'published'} readOnly={readOnly} save={save} publish={publish} unpublish={unpublish}
        onDuplicate={() => void duplicate().catch(() => setProblem('The form couldn’t be duplicated. Try again.'))} onDelete={canDelete ? () => void remove() : undefined} onTitle={onTitle}
        liveURL={settings.formURL?.replace(':id', String(id))} locales={locales} defaultLocale={localization ? localization.defaultLocale : undefined} origin={serverURL || undefined}
        openLibrary={collections.length ? openLibrary : undefined} art={art}
      />
      {collections.length > 0 && <ListDrawer onSelect={onSelect} />}
    </>
  )
}

/** Payload's own edit view, kept as a second tab for fields a site adds to forms. */
export function FormDetails(props: ComponentProps<typeof DefaultEditView>) {
  return <DefaultEditView {...props} />
}
