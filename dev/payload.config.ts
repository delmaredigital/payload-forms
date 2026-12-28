import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { de } from 'payload/i18n/de'
import { en } from 'payload/i18n/en'
import { es } from 'payload/i18n/es'
import { fr } from 'payload/i18n/fr'
import sharp from 'sharp'
import { formBlock, formsPlugin, webhook } from '@delmaredigital/payload-forms'
import { stripePayments } from '@delmaredigital/payload-forms/stripe'
import { people } from './extensions/people/index.ts'

const dir = path.dirname(fileURLToPath(import.meta.url))

// Of a Stripe sandbox. Without them, `dev/stripe.ts` stands in for Stripe.
const { STRIPE_SECRET_KEY: secretKey, STRIPE_WEBHOOK_SECRET: webhookSecret, PORT = '3210', FAKE_STRIPE_PORT = '3211' } = process.env

export default buildConfig({
  // Where people come back to after paying.
  serverURL: `http://localhost:${PORT}`,
  secret: 'only-for-development',
  telemetry: false,
  sharp,
  typescript: { autoGenerate: false },
  // Choose one under Account.
  i18n: { supportedLanguages: { en, de, es, fr } },
  db: sqliteAdapter({ client: { url: `file:${path.join(dir, '.data/dev.db')}` } }),
  admin: { user: 'users', importMap: { baseDir: dir, importMapFile: path.join(dir, 'app/(payload)/admin/importMap.js') }, autoLogin: { email: 'dev@example.com', password: 'dev-password' } },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    { slug: 'media', upload: { staticDir: path.join(dir, '.data/media') }, access: { read: () => true }, fields: [{ name: 'alt', type: 'text' }] },
    { slug: 'pages', admin: { useAsTitle: 'title' }, access: { read: () => true }, fields: [
      { name: 'title', type: 'text' },
      { name: 'layout', type: 'blocks', blocks: [formBlock(), { slug: 'text', fields: [{ name: 'text', type: 'textarea' }] }] },
    ] },
    // Forms can offer these as choices. What is full in one form is full in all of them.
    { slug: 'courses', admin: { useAsTitle: 'title' }, access: { read: () => true, update: ({ req }) => Boolean(req.user) && { title: { not_equals: 'Someone else’s course' } } }, fields: [
      { name: 'title', type: 'text', required: true },
      { name: 'places', type: 'number', min: 0 },
      { name: 'price', type: 'number' },
      { name: 'open', type: 'checkbox', defaultValue: true, label: 'Takes sign-ups' },
    ] },
  ],
  plugins: [formsPlugin({
    formURL: '/form/:id',
    payments: secretKey ? stripePayments({ secretKey, webhookSecret }) : stripePayments({ secretKey: 'sk_test_dev', webhookSecret: 'whsec_sk_test_dev', apiURL: `http://127.0.0.1:${FAKE_STRIPE_PORT}` }),
    extensions: [people({ admin: '/extensions/people/admin#PeopleAdmin' })],
    choiceSources: [{ name: 'courses', label: 'Courses', collection: 'courses', where: () => ({ open: { equals: true } }), sort: 'title', places: (course) => course.places ?? null, price: (course) => course.price }],
    uploads: { staticDir: path.join(dir, '.data/files') },
    // Stands in for a model, so the draft box can be tried without an account. It always writes the same form.
    drafts: { generate: async () => {
      await new Promise((done) => setTimeout(done, 1500))
      const question = (id: string, type: string, label: string, more = {}) => ({ id, type, label, help: null, required: false, halfWidth: false, choices: [], min: null, max: null, showWhen: null, ...more })
      return {
        name: 'Parish picnic', theme: 'site', oneQuestionAtATime: false, welcome: null, submitLabel: 'Sign up', thanks: { title: 'See you there!', message: null },
        pages: [{ title: 'Who’s coming?', description: null, questions: [
          question('name', 'shortText', 'Your name', { required: true, halfWidth: true }), question('email', 'email', 'Email', { required: true, halfWidth: true }),
          question('people', 'number', 'How many people are coming?', { required: true, min: 1 }),
          question('bring', 'radio', 'Can you bring something?', { choices: ['A salad', 'A dessert', 'Not this time'] }),
          question('what', 'shortText', 'What will you bring?', { showWhen: { question: 'bring', operator: 'isNot', value: 'Not this time' } }),
          question('allergies', 'longText', 'Any allergies?', { showWhen: { question: 'nothing', operator: 'is', value: 'x' } }),
        ] }],
      }
    } },
    followUps: { actions: [
      // Nothing listens there, so this shows what a failure looks like.
      webhook({ name: 'crm', label: 'Send to the CRM', url: 'http://127.0.0.1:9/forms' }),
    ] },
  })],
  onInit: async (payload) => {
    if ((await payload.count({ collection: 'users', overrideAccess: true })).totalDocs) return
    await payload.create({ collection: 'users', data: { email: 'dev@example.com', password: 'dev-password' } as never, overrideAccess: true })
  },
})
