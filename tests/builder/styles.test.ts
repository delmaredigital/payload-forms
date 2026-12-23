import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { builderStyles } from '../../src/builder/styles.js'

// The admin of Payload 3 has `--theme-…` colors, and the one of Payload 4 `--color-…`.
it('takes its colors from the admin of Payload 3 and of Payload 4', () => {
  const texts = [builderStyles, ...readdirSync('src/admin').map((name) => readFileSync(`src/admin/${name}`, 'utf8'))]
  const colors = texts.flatMap((text) => [...text.matchAll(/var\(--theme-[\w-]+(.{0,40})/g)])
  expect(colors.length).toBeGreaterThan(9)
  for (const [found, rest] of colors) expect(rest, found).toMatch(/^, ?(var\(--color-|color-mix\(in srgb,var\(--color-)/)
})
