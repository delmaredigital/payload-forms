import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import sharp from 'sharp'
import { createRecord, formsPlugin, webhook } from '@delmaredigital/payload-forms'

const dir = path.dirname(fileURLToPath(import.meta.url))

export default buildConfig({
  secret: 'only-for-development',
  telemetry: false,
  sharp,
  typescript: { autoGenerate: false },
  db: sqliteAdapter({ client: { url: `file:${path.join(dir, '.data/dev.db')}` } }),
  admin: { user: 'users', importMap: { baseDir: dir, importMapFile: path.join(dir, 'app/(payload)/admin/importMap.js') }, autoLogin: { email: 'dev@example.com', password: 'dev-password' } },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    { slug: 'media', upload: { staticDir: path.join(dir, '.data/media') }, access: { read: () => true }, fields: [{ name: 'alt', type: 'text' }] },
    { slug: 'people', admin: { useAsTitle: 'name' }, fields: [{ name: 'name', type: 'text' }, { name: 'email', type: 'email' }] },
  ],
  plugins: [formsPlugin({
    formURL: '/form/:id',
    uploads: { staticDir: path.join(dir, '.data/files') },
    followUps: { actions: [
      createRecord({ name: 'person', label: 'Add to people', description: 'Creates an entry under People.', collection: 'people', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email' }] }),
      // Nothing listens there, so this shows what a failure looks like.
      webhook({ name: 'crm', label: 'Send to the CRM', url: 'http://127.0.0.1:9/forms' }),
    ] },
  })],
  onInit: async (payload) => {
    if ((await payload.count({ collection: 'users' })).totalDocs) return
    await payload.create({ collection: 'users', data: { email: 'dev@example.com', password: 'dev-password' } as never })
  },
})
