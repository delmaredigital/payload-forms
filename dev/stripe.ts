// Stands in for Stripe while developing: a page to pay on, and the webhooks to the test site. Restarting it forgets every payment.
import { fakeStripe } from '../tests/server/fakeStripe.ts'

const site = `http://localhost:${process.env.PORT}/api/forms/payments/webhook`
const stripe = await fakeStripe({ port: Number(process.env.FAKE_STRIPE_PORT) })
stripe.listen(async ({ type, body, signature }) => {
  const { status } = await fetch(site, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body })
  console.log(`[stripe] ${type} → ${status}`)
})
console.log(`[stripe] stands in for Stripe on ${stripe.url}`)
