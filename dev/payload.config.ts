import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import sharp from 'sharp'
import { formsPlugin } from '@delmaredigital/payload-forms'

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
  ],
  plugins: [formsPlugin()],
  onInit: async (payload) => {
    if ((await payload.count({ collection: 'users' })).totalDocs) return
    await payload.create({ collection: 'users', data: { email: 'dev@example.com', password: 'dev-password' } as never })
  },
})
