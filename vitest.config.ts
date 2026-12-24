import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// `pnpm test:payload-4` runs the same tests against the copy of Payload 4 in compat/.
const compat = (name: string) => fileURLToPath(new URL(`./compat/payload-4/node_modules/${name}`, import.meta.url))
const alias = process.env.PAYLOAD_MAJOR === '4'
  ? ['payload', 'db-mongodb', 'db-postgres', 'db-sqlite', 'plugin-multi-tenant', 'ui'].map((name) => (name === 'payload' ? name : `@payloadcms/${name}`)).map((name) => ({ find: new RegExp(`^${name}$`), replacement: compat(name) }))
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
  // Many tests start several sites, which takes a busy machine with a real database more than Vitest's 5 seconds.
  test: { environment: 'node', include: ['tests/**/*.test.{ts,tsx}'], testTimeout: 30_000, hookTimeout: 30_000 },
})
