// The same styles <PayloadForm> adds by itself, for sites that load them on their own.
import { writeFileSync } from 'node:fs'
import { formStyles } from '../dist/react/styles.js'

writeFileSync(new URL('../dist/styles.css', import.meta.url), formStyles.trimStart())
