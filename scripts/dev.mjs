// Rebuilds the package on every change and runs the test site in dev/ against it.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('dev/.data', { recursive: true })
const run = (...args) => spawn('pnpm', ['exec', ...args], { stdio: 'inherit' })
const build = run('tsc', '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput')
const site = run('next', 'dev', 'dev', '-p', process.env.PORT ?? '3210')
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { build.kill(); site.kill() })
site.on('exit', () => build.kill())
