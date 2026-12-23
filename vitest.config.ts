import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// `pnpm test:payload-4` runs the same tests against the copy of Payload 4 in compat/.
const compat = (name: string) => fileURLToPath(new URL(`./compat/payload-4/node_modules/${name}`, import.meta.url))
const alias = process.env.PAYLOAD_MAJOR === '4'
  ? [{ find: /^payload$/, replacement: compat('payload') }, { find: '@payloadcms/db-mongodb', replacement: compat('@payloadcms/db-mongodb') }, { find: '@payloadcms/db-sqlite', replacement: compat('@payloadcms/db-sqlite') }, { find: '@payloadcms/plugin-multi-tenant', replacement: compat('@payloadcms/plugin-multi-tenant') }]
  : []
// The example extension imports the package by name, as a site would.
const src = (name: string) => fileURLToPath(new URL(`./src/${name}`, import.meta.url))
const own = [
  { find: /^@delmaredigital\/payload-forms$/, replacement: src('index.ts') },
  { find: /^@delmaredigital\/payload-forms\/extend$/, replacement: src('extend/index.tsx') },
  { find: /^@delmaredigital\/payload-forms\/core$/, replacement: src('core/index.ts') },
  { find: /^@delmaredigital\/payload-forms\/stripe$/, replacement: src('stripe/index.ts') },
]

export default defineConfig({
  resolve: { alias: [...alias, ...own] },
  test: { environment: 'node', include: ['tests/**/*.test.{ts,tsx}'], hookTimeout: 30_000 },
})
