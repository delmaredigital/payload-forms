import { defineConfig } from 'vitest/config'
import base from '../../vitest.config.js'

/** Only the measurements, which the tests leave out. */
export default defineConfig({ ...base, test: { ...base.test, include: ['tests/**/*.measure.ts'] } })
