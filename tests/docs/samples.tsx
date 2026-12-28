// The code samples of the docs site, so the type check notices when they no longer fit.
import { useMemo, type ReactNode } from 'react'
import { useLocale } from '@payloadcms/ui'
import { after } from 'next/server.js'
import { choiceId, createRecord, deleteForms, formsPlugin, getLiveForm, webhook, fromFormBuilder, formBlock, getFormsInPage, resolveText, runFormTasks, type QuestionType } from '../../src/index.js'
import { stripePayments } from '../../src/stripe/index.js'
import { FormBuilder } from '../../src/admin/index.js'
import type { ExtensionCheck, ServerExtension } from '../../src/index.js'
import { createAdminExtension, TextRow, type FormPanelProps } from '../../src/extend/index.js'
import type { Theme } from '../../src/templates/index.js'
import { PayloadForm, FormBlock, FormLoader, type FieldProps, type FormToShow } from '../../src/react/index.js'
import type { SendBody } from '../../src/react/PayloadForm.js'
import { createFormBlock, FormsProvider } from '../../src/puck/index.js'
import { de } from '../../src/languages/de.js'
import { deInformal } from '../../src/languages/de-informal.js'
import { fr } from '../../src/languages/fr.js'
import type { CollectionConfig, Payload } from 'payload'
declare const payload: Payload, form: FormToShow
const seatRow: QuestionType<number, { rows: number }> = {
  name: 'seatRow', kind: 'number', settings: { rows: (value) => (Number.isInteger(value) ? undefined : 'must be a whole number') },
  parse: (value, { rows }) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= rows ? { value } : { error: { code: 'noSuchRow' } },
  format: (value) => `Row ${value}`,
}
export const SeatRow = ({ value, onChange, controlProps }: FieldProps) => (
  <input {...controlProps} type="number" value={(value as number) ?? ''} onChange={(event) => onChange(event.target.value === '' ? undefined : event.target.valueAsNumber)} />
)
const brand: Theme = { id: 'brand', name: 'Our brand', design: { background: '#ffffff', text: '#1c1c1e', accent: '#0b6e4f', headingFont: 'brand', corners: 'round' } }
export const a = (
  <FormBuilder
    themes={[brand]} fonts={{ brand: { label: 'Inter', stack: '"Inter", sans-serif' } }} questionTypes={[seatRow]} components={{ seatRow: SeatRow }}
    typeOptions={{ seatRow: { label: 'Seat row', settings: { rows: 20 }, Settings: ({ settings, onChange }) => <label>Rows <input type="number" value={settings.rows} onChange={(event) => onChange({ rows: event.target.valueAsNumber })} /></label> } }}
  />
)
export const b = <><PayloadForm form={form} questionTypes={[seatRow]} components={{ seatRow: SeatRow }} /><FormLoader id={3} /></>
export const uncounted = formsPlugin({ insights: false })
export const plugin = formsPlugin({
  questionTypes: [seatRow], responses: { encrypt: true }, builder: '/forms/Builder#Builder', formURL: '/forms/:id', uploads: { maxBytes: 20_000_000 },
  submissions: { verify: async ({ token, sending }) => sending === 'response' || Boolean(token) },
  followUps: {
    from: { name: 'Example', address: 'forms@example.com' }, background: (work) => after(work),
    actions: [
      createRecord({ name: 'lead', label: 'Create a lead', collection: 'leads' as never, fields: [{ name: 'email', label: 'Email', required: true }], deliveryField: 'delivery', data: (inputs, { form }) => ({ ...inputs, source: form.title }) }),
      webhook({ name: 'crm', label: 'Send to the CRM', url: 'https://crm.example.com/hooks/forms', secret: process.env.CRM_WEBHOOK_SECRET }),
      { name: 'newsletter', label: 'Add', transaction: true, inputs: [{ name: 'email', label: 'Email', required: true }], run: async ({ inputs, delivery }) => { console.log(inputs.email, delivery.id) } },
    ],
  },
})
export const paid = formsPlugin({ formURL: '/forms/:id', payments: stripePayments({ secretKey: process.env.STRIPE_SECRET_KEY, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET }) })
declare const secrets: { get: (name: string) => Promise<string> }
export const paidPerTenant = stripePayments({
  account: ({ form }) => form.doc.tenant as number,
  keys: async (tenant) => ({ secretKey: await secrets.get(`stripe-key-${tenant}`), webhookSecret: await secrets.get(`stripe-webhook-${tenant}`) }),
  origins: async ({ payload, form }) => {
    const { domain } = await payload.findByID({ collection: 'tenants' as never, id: form.doc.tenant as number, overrideAccess: true }) as unknown as { domain: string }
    return [`https://${domain}`]
  },
})
export const paidForm = <PayloadForm form={form} onSent={(answers, { booking, payment }) => console.log(answers, booking, payment?.amount, payment?.currency)} onPaid={({ amount, currency }) => console.log(amount, currency)} />
export async function c(data: unknown) {
  await runFormTasks(payload)
  const { title, definition, followUps, notes } = fromFormBuilder(data, { payload })
  await payload.create({ collection: 'new-forms' as never, draft: true, data: { title, definition, followUps } as never, overrideAccess: true })
  return <FormsProvider forms={await getFormsInPage(payload, data, { block: 'ContactForm' })}>{notes}</FormsProvider>
}
export const config = { components: { Form: createFormBlock() } }
export const germanConfig = {
  components: {
    Form: createFormBlock({
      locale: 'de',
      languages: { de },
      label: 'Formular',
      editorTexts: {
        form: 'Formular',
        choose: 'Formular auswählen',
        untitled: 'Formular ohne Namen',
        none: 'Keine veröffentlichten Formulare gefunden.',
        loadFailed: 'Die Formulare konnten nicht geladen werden. Bitte noch einmal suchen.',
        empty: 'Bitte in den Einstellungen dieses Blocks ein Formular auswählen.',
        unavailable: 'Dieses Formular ist nicht veröffentlicht oder nimmt gerade keine Antworten an. Besucher sehen hier einen kurzen Hinweis.',
      },
    }),
  },
}
export const configFor = (locale: string) => ({ components: { Form: createFormBlock({ locale, languages: { de: deInformal, fr } }) } })
/** Of payload-puck, which isn't installed here. */
declare const PuckConfigProvider: (props: { config: object; children: ReactNode }) => ReactNode
export function PuckProvider({ children }: { children: ReactNode }) {
  const code = useLocale()?.code
  const config = useMemo(() => configFor(code ?? 'de'), [code])
  return <PuckConfigProvider config={config}>{children}</PuckConfigProvider>
}

interface Settings { list?: string }
declare const addToList: (list: string, email: unknown, options: { idempotencyKey: string | number }) => Promise<void>
const check: ExtensionCheck<Settings> = ({ definition, settings }) => {
  const asks = definition.pages.some((page) => page.questions.some(({ type }) => type === 'email'))
  return settings?.list && !asks ? [{ message: 'The newsletter needs a question that asks for an email.' }] : []
}
export const newsletter: ServerExtension<Settings> = {
  name: 'newsletter', admin: '/forms/newsletter/admin#NewsletterAdmin', check,
  actions: [{
    name: 'subscribe', label: 'Add to the newsletter', hidden: true, inputs: [{ name: 'email', label: 'Email', required: true, types: ['email'] }],
    run: async ({ inputs, settings, delivery }) => { if (settings?.list) await addToList(settings.list, inputs.email, { idempotencyKey: delivery.id }) },
  }],
  followUps: ({ definition, settings }) => {
    const email = definition.pages.flatMap((page) => page.questions).find(({ type }) => type === 'email')
    if (!settings?.list || !email) return []
    return [{ id: 'subscribe', type: 'action', action: 'subscribe', inputs: { email: email.id }, when: { match: 'all', conditions: [{ question: email.id, operator: 'answered' }] } }]
  },
}
const FormPanel = ({ value, onChange }: FormPanelProps<Settings>) => <TextRow label="List" value={value?.list ?? ''} onChange={(list) => onChange(list ? { list } : undefined)} />
export const NewsletterAdmin = createAdminExtension({ name: 'newsletter', label: 'Newsletter', check, panels: { form: FormPanel } })
const extensions = [{ name: 'seats', questionTypes: [seatRow], components: { seatRow: SeatRow }, messages: { noSuchRow: 'We don’t have that row.' } }]
export const d = <PayloadForm form={form} extensions={extensions} />

declare const teamsLedBy: (user: unknown) => number[]
export const teams = formsPlugin({
  access: { manage: ({ req }) => (req.user ? { team: { in: teamsLedBy(req.user) } } : false) },
  overrides: { forms: (forms) => ({ ...forms, fields: [...forms.fields, { name: 'team', type: 'relationship', relationTo: 'teams' as never, required: true, defaultValue: ({ user }: { user: { teams?: number[] } | null }) => user?.teams?.[0] }] }) },
})
export const tenants = formsPlugin({
  access: { readRestricted: ({ req }) => ({ tenant: { in: teamsLedBy(req.user) } }) },
  followUps: {
    from: async ({ payload, form }) => {
      const tenant = await payload.findByID({ collection: 'tenants' as never, id: form.doc.tenant as number, overrideAccess: true }) as unknown as { name: string }
      return { name: tenant.name, address: 'forms@example.com' }
    },
    actions: [createRecord({ name: 'lead', label: 'Create a lead', collection: 'leads' as never, fields: [{ name: 'email', label: 'Email', required: true }], data: (inputs, { form }) => ({ ...inputs, tenant: form.doc.tenant }) })],
  },
})
export async function leave(id: number, data: unknown) {
  const where = { tenant: { equals: id } }
  await getLiveForm(payload, 1, { where })
  await getLiveForm(payload, 1, { searchParams: Promise.resolve({ a: '1' }) })
  await getFormsInPage(payload, data, { where })
  await deleteForms(payload, { where })
}
export const pages = { slug: 'pages', fields: [{ name: 'layout', type: 'blocks', blocks: [formBlock()] }] } satisfies CollectionConfig
export async function titleOf(id: string) {
  const definition = (await getLiveForm(payload, id))?.definition
  return resolveText(definition?.welcome?.title) || resolveText(definition?.pages[0]?.title)
}
declare const block: { blockType: 'form'; form?: (number | null) | { id: number; title: string } }
export const shown = <FormBlock form={block.form} locale="de" />
export const Courses: CollectionConfig = {
  slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true },
  fields: [
    { name: 'title', type: 'text', required: true }, { name: 'startsAt', type: 'date', required: true }, { name: 'signUpUntil', type: 'date', required: true },
    { name: 'places', type: 'number', min: 0 }, { name: 'price', type: 'number', min: 0 },
  ],
}
interface Evening { id: string; title: string; places?: number | null; price?: number | null }
interface Course { id: number; title: string; createdAt: string; startsAt: string; signUpUntil: string; places?: number | null; price?: number | null; evenings?: Evening[] | null }
export const courses = formsPlugin({
  formURL: '/forms/:id',
  choiceSources: [{
    name: 'courses', label: 'Courses', collection: 'courses', where: () => ({ signUpUntil: { greater_than: new Date().toISOString() } }), sort: 'startsAt',
    places: (course: Course) => course.places ?? null, price: (course: Course) => course.price,
  }],
})
export const evenings = formsPlugin({
  choiceSources: [{
    name: 'evenings', label: 'Course evenings', collection: 'courses', where: () => ({ signUpUntil: { greater_than: new Date().toISOString() } }),
    places: (course: Course) => course.places ?? null, price: (course: Course) => course.price,
    choices: (course: Course) => (course.evenings ?? []).map((evening) => ({ id: evening.id, label: `${course.title}, ${evening.title}`, places: evening.places ?? null, price: evening.price })),
  }],
})
export const ownCourses = formsPlugin({ choiceSources: [{ name: 'courses', collection: 'courses', tenant: 'tenant', places: (course: Course) => course.places ?? null }] })
export const signUp = (course: Course) => <><a href={`/forms/3?course=${choiceId(course)}`}>Sign up</a><a href={`/forms/3?course=${choiceId(course, course.evenings![0]!.id)}`}>Monday</a></>
export const ownForm = (key: string) => fetch(`/api/forms/${form.id}/submit`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ version: form.version, key, answers: { course: '7-mb3x1k' }, shown: { course: { '7-mb3x1k': { label: 'Pottery', price: 45 } } } } satisfies SendBody),
})
