// Rebuilds the package on every change and runs the test site in dev/ against it, with a stand-in for Stripe.
// With STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET of a Stripe sandbox, payments go to Stripe instead.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('dev/.data', { recursive: true })
const port = process.env.PORT ?? '3210'
const env = { ...process.env, PORT: port, FAKE_STRIPE_PORT: process.env.FAKE_STRIPE_PORT ?? String(Number(port) + 1) }
const run = (...args) => spawn('pnpm', ['exec', ...args], { stdio: 'inherit', env })
const build = run('tsc', '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput')
const site = run('next', 'dev', 'dev', '-p', port)
const stripe = process.env.STRIPE_SECRET_KEY ? undefined : spawn(process.execPath, ['dev/stripe.ts'], { stdio: 'inherit', env })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { build.kill(); site.kill(); stripe?.kill() })
site.on('exit', () => { build.kill(); stripe?.kill() })
