import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

const src = resolve(import.meta.dirname, '../../src')
/** Every package a part of the plugin pulls in, through all files it imports. Types don't count: they are gone when it runs. */
function packages(part: string): string[] {
  const [seen, found] = [new Set<string>(), new Set<string>()]
  const follow = (file: string, from: string) => {
    if (!from.startsWith('.')) return void found.add(from)
    const target = resolve(dirname(file), from.replace(/\.js$/, ''))
    visit([`${target}.ts`, `${target}.tsx`].find((path) => { try { return readFileSync(path) } catch { return false } })!)
  }
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const code = readFileSync(file, 'utf8')
    // Those loaded later count too.
    for (const [, from] of code.matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]/g)) follow(file, from!)
    for (const [, clause, from] of code.matchAll(/^(?:import|export)\s+(?:([^'"]*?)\s+from\s+)?['"]([^'"]+)['"]/gms)) {
      if (clause?.startsWith('type ') || (clause?.startsWith('{') && clause.slice(1, -1).split(',').every((name) => !name.trim() || name.trim().startsWith('type ')))) continue
      follow(file, from!)
    }
  }
  for (const file of readdirSync(join(src, part), { recursive: true }) as string[]) if (/\.tsx?$/.test(file)) visit(join(src, part, file))
  expect([...seen].map((file) => relative(src, file))).toContain(`${part}/${({ builder: 'Builder.tsx', server: 'plugin.ts', admin: 'index.tsx', extend: 'index.tsx' } as Record<string, string>)[part] ?? 'index.ts'}`)
  return [...found].sort()
}

// So that an app with its own storage and its own screens can use these without Payload.
it.each([
  ['core', []],
  ['react', ['react']],
  ['templates', []],
  ['builder', ['@dnd-kit/core', '@dnd-kit/sortable', 'react']],
])('%s needs neither Payload nor Next.js', (part, expected) => {
  expect(packages(part)).toEqual(expected)
})

it('only its own entry loads Stripe, so sites without payments don’t need it', () => {
  expect(packages('stripe')).toContain('stripe')
  for (const part of ['server', 'admin', 'react', 'builder', 'extend']) expect(packages(part), part).not.toContain('stripe')
})

it('visitors get the part about paying only with a form that asks for money', () => {
  const read = (file: string) => readFileSync(join(src, 'react', file), 'utf8')
  const code = read('PayloadForm.tsx') + read('FormLoader.tsx')
  // Types are gone when it runs, and `import()` waits until it is needed.
  expect(code).toContain("await import('./Payment.js')")
  expect([...code.matchAll(/^import (?!type )[^'"]*from ['"]\.\/(Payment|paymentTexts|allTexts)\.js['"]/gm)]).toEqual([])
  expect(read('index.ts')).not.toMatch(/\/(Payment|paymentTexts)\.js/)
})
