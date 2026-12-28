'use client'

import { DefaultEditView, useAuth, SetStepNav, useConfig, useDocumentDrawerContext, useDocumentInfo, useListDrawer } from '@payloadcms/ui'
import { useRouter } from 'next/navigation.js'
import type { ClientCollectionConfig, Data } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { AdminLanguage } from './AdminLanguage.js'
import { Builder, withArt, type BuilderExtensions, type PaymentConnection, type SaveResult } from '../builder/Builder.js'
import type { DraftResult } from '../builder/DraftForm.js'
import { TemplatePicker, type TemplateRest } from '../builder/TemplatePicker.js'
import { useT, type Translate, type Translations } from '../builder/translate.js'
import type { Draft } from '../builder/useDraft.js'
import { defaultDesign, extensionOf, fullName, isRecord, outdated, readStages, stamped, VERSIONS, withFullNames, type Answers, type FollowUp, type FormDefinition, type FormImage } from '../core/index.js'
import { AdminExtensions } from '../extend/context.js'
import type { AdminExtension } from '../extend/types.js'
import { withVisitorExtensions } from '../react/extensions.js'
import type { SendResult } from '../react/PayloadForm.js'
import { fontStacks } from '../react/look.js'
import { createRequest, type Request } from './request.js'
import { useTitle } from './useTitle.js'
import type { BuilderSettings, OfferedChoices } from '../server/options.js'
import { templates as builtInTemplates, type Template } from '../templates/index.js'
import { ART_PREFIX, artNames } from '../templates/templates.js'

export type { BuilderExtensions } from '../builder/Builder.js'
export type { TypeOptions } from '../builder/editor.js'

export interface FormBuilderProps extends BuilderExtensions {
  /** Shown before the built-in templates. */
  templates?: readonly Template[]
  /**
   * What the builder says, by its English texts: `{ de: { Publish: 'Freigeben' } }`.
   * For the inbox and the insights as well, put it in the Payload config, under
   * `i18n.translations.de.payloadForms`.
   */
  translations?: Translations
}

type FormDoc = Data & { id: number | string; title?: string; definition?: unknown; updatedAt: string; _status?: string; acceptingResponses?: boolean; closesAt?: string | null; template?: boolean; followUps?: unknown; extensions?: unknown; stages?: unknown; keepDays?: number | null }

const isDefinition = (value: unknown): value is FormDefinition =>
  isRecord(value) && Array.isArray(value.pages) && value.pages.length > 0 && value.pages.every((page) => isRecord(page) && Array.isArray(page.questions))

const visitorParts = (extensions: readonly AdminExtension[]) => extensions.map(({ name, visitor }) => ({ name, ...visitor }))

/** What the extensions of this site add, with what was given to the builder itself on top. */
function useAdditions({ questionTypes, components, answerChecks, typeOptions, fonts, themes, templates, messages }: FormBuilderProps) {
  const t = useT()
  const extensions = useContext(AdminExtensions)
  return useMemo(() => {
    const visitor = visitorParts(extensions)
    const { fonts: _, ...added } = withVisitorExtensions(visitor, { questionTypes, components, answerChecks, messages })
    return {
      extensions: extensions.map((extension) => ({ ...extension, label: t.with(extension.translations)(extension.label) })),
      templates: [...inLanguage(templates, t), ...extensions.flatMap(({ name, templates, translations }) => inLanguage(templates, t.with(translations)).map((template) => ({ ...template, id: fullName(name, template.id) }))), ...inLanguage(builtInTemplates, t)],
      additions: {
        ...added,
        typeOptions: Object.assign({}, ...extensions.map(({ name, typeOptions, translations }) => withFullNames(name, labeled(typeOptions, t.with(translations)))), labeled(typeOptions, t)),
        fonts: Object.assign({}, ...extensions.map(({ name, visitor, translations }) => withFullNames(name, labeled(visitor?.fonts, t.with(translations)))), labeled(fonts, t)),
        themes: [...(themes ?? []).map((theme) => ({ ...theme, name: t(theme.name) })), ...extensions.flatMap(({ name, themes, translations }) => (themes ?? []).map((theme) => ({ ...theme, id: fullName(name, theme.id), name: t.with(translations)(theme.name) })))],
      } satisfies BuilderExtensions,
    }
  }, [extensions, questionTypes, components, answerChecks, typeOptions, fonts, themes, templates, messages, t])
}
/* Names come in English from the site and its extensions. From here on, they are what editors read. */
const labeled = <T extends { label?: string }>(record: Readonly<Record<string, T>> | undefined, t: Translate): Record<string, T> =>
  Object.fromEntries(Object.entries(record ?? {}).map(([name, one]) => [name, one.label ? { ...one, label: t(one.label) } : one]))
const inLanguage = (templates: readonly Template[] | undefined, t: Translate) =>
  (templates ?? []).map((template) => ({ ...template, name: t(template.name), description: t(template.description), category: t(template.category) }))
const actionsIn = (actions: BuilderSettings['actions'] | undefined, extensions: readonly AdminExtension[], t: Translate) => actions?.map((action) => {
  const own = t.with(extensions.find(({ name }) => name === extensionOf(action.name))?.translations)
  return { ...action, label: own(action.label), description: action.description && own(action.description), inputs: action.inputs?.map((input) => ({ ...input, label: own(input.label) })) }
})

/**
 * Says which versions of the extensions this was made with. Someone can have the
 * builder open since before an update, and only that browser knows it.
 */
const withVersions = (versions: BuilderSettings['extensions'] = [], definition: FormDefinition, extensions: Record<string, unknown> | undefined) =>
  ({ definition: withStamps(definition, 'versions', versions), extensions: extensions ? withStamps(extensions, VERSIONS, versions) : null })
/** Nothing is added where there is nothing to say: the form would look changed. */
const withStamps = <T extends object>(data: T, key: string, versions: NonNullable<BuilderSettings['extensions']>): T => {
  const { [key]: given, ...rest } = data as Record<string, unknown>
  const stamps = stamped(versions, given)
  return (Object.keys(stamps).length ? { ...rest, [key]: stamps } : rest) as T
}

/** The builder, as the edit view of the forms collection. */
export const FormBuilder = (props: FormBuilderProps) => <AdminLanguage translations={props.translations}><BuilderTab {...props} /></AdminLanguage>
function BuilderTab(props: FormBuilderProps) {
  const t = useT()
  const { extensions, additions, templates } = useAdditions(props)
  const { config, getEntityConfig } = useConfig()
  const { id, data, collectionSlug, hasSavePermission, hasDeletePermission, hasPublishedDoc, isTrashed } = useDocumentInfo()
  const { setDocumentTitle } = useTitle()
  const drawer = useDocumentDrawerContext()
  const router = useRouter()
  const slug = collectionSlug!
  const settings = ((getEntityConfig({ collectionSlug: slug }) as ClientCollectionConfig | null)?.admin?.custom?.payloadForms ?? {}) as Partial<BuilderSettings>
  const { serverURL, routes } = config
  const api = formatAdminURL({ apiRoute: routes.api, path: `/${slug}`, serverURL })
  const artBase = `${routes.api}/${slug}/art/`
  const [created, setCreated] = useState<FormDoc>()
  const doc = created ?? (id === undefined ? undefined : (data as FormDoc | undefined))

  const missing = settings.extensions?.filter(({ name, admin }) => admin && !extensions.some((extension) => extension.name === name)).map(({ name }) => name).join(', ')
  useEffect(() => {
    if (missing) console.error(`[payload-forms] The admin part of these extensions didn’t load: ${missing}. It needs the same name as the server part, and the import map has to be up to date (payload generate:importmap).`)
  }, [missing])

  const request = useMemo(() => createRequest(api), [api])
  const open = useCallback((form: FormDoc) => router.push(formatAdminURL({ adminRoute: routes.admin, path: `/collections/${slug}/${form.id}` })), [router, routes.admin, slug])

  // Without it, an editor would look for settings that aren't there, and never know why.
  const incomplete = missing ? <p role="alert" style={{ padding: '0 24px 12px', color: 'var(--theme-error-600, var(--color-text-danger))' }}>{t('Some settings are missing here, because a part of this site didn’t load: {names}. Ask your developer to run “payload generate:importmap” and to check that both parts have the same name.', { names: missing })}</p> : null

  if (!doc) {
    return (
      <>{incomplete}<Start
        slug={slug} request={request} versions={settings.extensions} templates={templates} artBase={artBase} additions={additions} origin={serverURL} drafts={settings.drafts}
        // In a drawer there's no page to go to, so the builder opens in place.
        onCreated={(form) => { if (drawer?.drawerSlug) { setCreated(form); void drawer.onSave?.({ doc: form, operation: 'create', result: form }) } else open(form) }}
      /></>
    )
  }
  return (
    <>{incomplete}<Edit
      key={doc.id} doc={doc} request={request} settings={settings} extensions={extensions} additions={additions} artBase={artBase} readOnly={!hasSavePermission || isTrashed === true} hasPublished={!created && hasPublishedDoc}
      slug={slug} onTitle={setDocumentTitle} canDelete={hasDeletePermission === true && !drawer?.drawerSlug} open={open} onSaved={(form) => void drawer?.onSave?.({ doc: form, operation: 'update', result: form })}
      onDeleted={() => router.push(formatAdminURL({ adminRoute: routes.admin, path: `/collections/${slug}` }))}
    /></>
  )
}

function Start({ slug, request, versions, templates, artBase, additions, origin, drafts, onCreated }: {
  slug: string; request: Request; versions: BuilderSettings['extensions']; templates: readonly Template[]; artBase: string; additions: BuilderExtensions; origin?: string; drafts?: boolean; onCreated: (form: FormDoc) => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [own, setOwn] = useState<{ id: string | number; name: string; definition: FormDefinition; rest: TemplateRest }[]>([])
  useEffect(() => {
    let gone = false
    // Drafts too: a template is for the team, so it never has to be published.
    void request<{ docs: FormDoc[] }>('?draft=true&depth=0&limit=100&sort=title&where[template][equals]=true').then((result) => {
      // Without them, the built-in templates are still there.
      if (gone || !result.ok) return
      setOwn(result.data.docs.flatMap((form) => (isDefinition(form.definition) ? [{ id: form.id, name: form.title || t('Untitled form'), definition: form.definition, rest: { followUps: Array.isArray(form.followUps) ? form.followUps : undefined, extensions: isRecord(form.extensions) ? form.extensions : undefined, stages: readStages(form.stages) } }] : [])))
    })
    return () => { gone = true }
  }, [request])
  const ready = useMemo(() => templates.map((template) => ({ ...template, definition: withArt(template.definition, ART_PREFIX, artBase) })), [templates, artBase])
  const pick = async (name: string, definition: FormDefinition, { followUps, extensions, stages }: TemplateRest = {}) => {
    setBusy(true)
    setError('')
    const result = await request<{ doc: FormDoc }>('?draft=true&depth=0&start=true', 'POST', { title: name || t('Untitled form'), followUps: followUps ?? null, ...(stages?.length && { stages }), ...withVersions(versions, definition, extensions), acceptingResponses: true, _status: 'draft' })
    if (result.ok) return onCreated(result.data.doc)
    setError(result.message ? t.message(result.message) : t('The form couldn’t be created. Try again.'))
    setBusy(false)
  }
  const draft = useCallback(async (description: string, signal: AbortSignal): Promise<DraftResult> => {
    try {
      const response = await fetch(request.url('/draft'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description }), signal })
      return (await response.json()) as DraftResult
    } catch { return { ok: false, error: 'offline' } }
  }, [request])
  const fonts = { ...fontStacks, ...Object.fromEntries(Object.entries(additions.fonts ?? {}).map(([name, { stack }]) => [name, stack])) }
  return (
    <>
      <SetStepNav nav={[{ label: t('Forms'), url: `/collections/${slug}` }, { label: t('New form') }]} />
      <TemplatePicker draft={drafts ? draft : undefined} templates={ready} own={own} onPick={(...picked) => void pick(...picked)} busy={busy} error={error} origin={origin} questionTypes={additions.questionTypes} components={additions.components} fonts={fonts} />
    </>
  )
}

function Edit({ doc, request, settings, extensions, additions, artBase, readOnly, hasPublished, slug, onTitle, canDelete, open, onSaved, onDeleted }: {
  doc: FormDoc; request: Request; settings: Partial<BuilderSettings>; extensions: readonly AdminExtension[]; additions: BuilderExtensions; artBase: string; readOnly: boolean; hasPublished: boolean
  slug: string; onTitle: (title: string) => void; canDelete: boolean; open: (form: FormDoc) => void; onSaved: (form: FormDoc) => void; onDeleted: () => void
}) {
  const t = useT()
  const { config } = useConfig()
  const { user } = useAuth()
  const { localization, serverURL } = config
  const { id } = doc
  // A form made through the API can be empty or broken. Start it over instead of failing.
  const initial = useRef<Draft>({
    title: doc.title ?? '', acceptingResponses: doc.acceptingResponses !== false, closesAt: doc.closesAt ?? null, template: doc.template === true, keepDays: doc.keepDays ?? null, followUps: Array.isArray(doc.followUps) ? (doc.followUps as FollowUp[]) : [],
    extensions: isRecord(doc.extensions) ? doc.extensions : {}, stages: readStages(doc.stages),
    definition: isDefinition(doc.definition) ? doc.definition : { design: defaultDesign, pages: [{ id: 'page-1', questions: [] }] },
  }).current
  const updatedAt = useRef(doc.updatedAt)
  // From when the page was loaded, like the code that runs in it.
  const versions = useRef(settings.extensions).current
  // Changing one part of it would mix old and new, and nobody could read it anymore.
  const unreadable = outdated(versions ?? [], doc.definition, doc.extensions).join(', ')

  const send = useCallback(async (body: object, query: string): Promise<SaveResult> => {
    const result = await request<{ doc: FormDoc }>(`/${id}?depth=0&${query}&seen=${encodeURIComponent(updatedAt.current)}`, 'PATCH', body)
    if (!result.ok) return { ok: false, conflict: result.status === 409, message: result.message }
    const saved = result.data.doc
    updatedAt.current = saved.updatedAt
    onSaved(saved)
    return { ok: true }
  }, [id, request, onSaved])
  const save = useCallback((draft: Draft) => send({ ...draft, ...withVersions(versions, draft.definition, draft.extensions), _status: 'draft' }, 'draft=true&builder=true'), [send, versions])
  const publish = useCallback((draft: Draft) => send({ ...draft, ...withVersions(versions, draft.definition, draft.extensions), _status: 'published' }, 'draft=false'), [send, versions])
  const test = useCallback(async ({ definition, extensions, followUps }: Draft, answers: Answers): Promise<SendResult> => {
    const result = await request<SendResult>(`/${id}/test`, 'POST', { ...withVersions(versions, definition, extensions), followUps, answers })
    return result.ok ? result.data : { ok: false, error: 'unavailable', message: t('These answers couldn’t be checked. Try again.') }
  }, [id, request, versions])
  const checkPayments = useCallback(async () => {
    const result = await request<PaymentConnection>(`/${id}/payments`)
    return result.ok && typeof result.data?.ready === 'boolean' ? result.data : undefined
  }, [id, request])
  const loadChoices = useCallback(async () => {
    const result = await request<{ sources: Record<string, OfferedChoices> }>(`/${id}/choices`)
    return result.ok && isRecord(result.data?.sources) ? result.data.sources as Record<string, OfferedChoices> : undefined
  }, [id, request])
  const unpublish = useCallback(() => send({ _status: 'draft' }, 'draft=false'), [send])

  const duplicate = async () => {
    const result = await request<{ doc: FormDoc }>(`/${id}/duplicate?draft=true&depth=0`, 'POST', { _status: 'draft' })
    if (result.ok) open(result.data.doc)
    else setProblem(t('The form couldn’t be duplicated. Try again.'))
  }
  const remove = async () => {
    const result = await request(`/${id}`, 'DELETE')
    if (result.ok) onDeleted()
    else setProblem(result.message ? t.message(result.message) : t('The form couldn’t be deleted. Try again.'))
  }
  const [problem, setProblem] = useState('')

  /* The media library */
  const collections = useMemo(() => {
    const uploads = config.collections.filter(({ upload }) => upload).map(({ slug }) => slug as string)
      // What visitors sent is private, and nothing for a public form.
      .filter((slug) => slug !== settings.slugs?.files)
    return settings.media ? uploads.filter((slug) => settings.media!.includes(slug)) : uploads
  }, [config.collections, settings.media, settings.slugs])
  const [ListDrawer, , { openDrawer, closeDrawer }] = useListDrawer({ collectionSlugs: collections as never })
  const picked = useRef<((image: FormImage) => void) | undefined>(undefined)
  const openLibrary = useCallback((onPick: (image: FormImage) => void) => { picked.current = onPick; openDrawer() }, [openDrawer])
  const onSelect: ComponentProps<typeof ListDrawer>['onSelect'] = ({ doc }) => {
    if (typeof doc?.url === 'string' && /^image\//.test(String(doc.mimeType ?? 'image/'))) {
      picked.current?.({ url: doc.url, media: doc.id as string, ...(typeof doc.alt === 'string' && doc.alt && { alt: doc.alt }), ...(typeof doc.focalX === 'number' && { focusX: doc.focalX }), ...(typeof doc.focalY === 'number' && { focusY: doc.focalY }) })
    }
    closeDrawer()
  }

  const locales = localization ? localization.locales.map((locale) => ({ code: locale.code, label: typeof locale.label === 'string' ? locale.label : locale.label?.[t.language] ?? locale.label?.en ?? locale.code })) : undefined
  const actions = useMemo(() => actionsIn(settings.actions, extensions, t), [settings.actions, extensions, t])
  const sources = useMemo(() => settings.sources?.map((source) => ({ ...source, label: t(source.label) })), [settings.sources, t])
  const art = useMemo(() => artNames.map((name) => ({ name, url: `${artBase}${name}.svg` })), [artBase])
  return (
    <>
      <SetStepNav nav={[{ label: t('Forms'), url: `/collections/${slug}` }, { label: doc.title || t('Untitled form') }]} />
      {problem && <p role="alert" style={{ padding: '0 24px 12px', color: 'var(--theme-error-600, var(--color-text-danger))' }}>{problem}</p>}
      {unreadable && <p role="alert" style={{ padding: '0 24px 12px', color: 'var(--theme-error-600, var(--color-text-danger))' }}>{t('This form can’t be changed right now, because this site can’t read what a part of it stored: {names}. Visitors may not be able to send it either. Nothing is lost. Ask your developer to look at the server’s log.', { names: unreadable })}</p>}
      <Builder
        {...additions} extensions={extensions} initial={initial} published={hasPublished} changed={doc._status !== 'published'} readOnly={readOnly || Boolean(unreadable)} test={test} save={save} publish={publish} unpublish={unpublish}
        onDuplicate={() => void duplicate()} onDelete={canDelete ? () => void remove() : undefined} onTitle={onTitle}
        liveURL={settings.formURL?.replace(':id', String(id))} locales={locales} defaultLocale={(localization && localization.defaultLocale) || undefined} origin={serverURL || undefined}
        actions={actions} uploads={settings.uploads} canRestrict={settings.restricted} canPay={settings.payments} checkPayments={checkPayments} sources={sources} loadChoices={loadChoices} me={user?.email ?? undefined}
        openLibrary={collections.length ? openLibrary : undefined} art={art}
      />
      {collections.length > 0 && <ListDrawer onSelect={onSelect} />}
    </>
  )
}

export { FormInsights } from './Insights.js'
export { AnswersField, FormResponses } from './Responses.js'

/** Payload's own edit view, kept as a second tab for fields a site adds to forms. */
export function FormDetails(props: ComponentProps<typeof DefaultEditView>) {
  return <DefaultEditView {...props} />
}
