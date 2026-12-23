import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { de } from 'payload/i18n/de'
import { en } from 'payload/i18n/en'
import { es } from 'payload/i18n/es'
import { fr } from 'payload/i18n/fr'
import sharp from 'sharp'
import { formsPlugin, webhook } from '@delmaredigital/payload-forms'
import { people } from './extensions/people/index.ts'

const dir = path.dirname(fileURLToPath(import.meta.url))

export default buildConfig({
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
  ],
  plugins: [formsPlugin({
    formURL: '/form/:id',
    extensions: [people({ admin: '/extensions/people/admin#PeopleAdmin' })],
    uploads: { staticDir: path.join(dir, '.data/files') },
    followUps: { actions: [
      // Nothing listens there, so this shows what a failure looks like.
      webhook({ name: 'crm', label: 'Send to the CRM', url: 'http://127.0.0.1:9/forms' }),
    ] },
  })],
  onInit: async (payload) => {
    if ((await payload.count({ collection: 'users' })).totalDocs) return
    await payload.create({ collection: 'users', data: { email: 'dev@example.com', password: 'dev-password' } as never })
  },
})
