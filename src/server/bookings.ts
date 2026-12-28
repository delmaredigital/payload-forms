import { commitTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { newId } from './ids.js'
import { startSteps } from './mongo.js'
import type { FormsContext } from './options.js'
import { givePlacesBack, grantPlaces, keepAmount, openRegister, placeFrom, type Booking, type Over } from './places.js'
import { complete, dueNow, lookAgain, settleGrant, type StartedResponse } from './responses.js'
import { updateIf } from './updateIf.js'

type Id = number | string
export type BookingResult = { ok: true; booking: Booking; /** Follow-ups that are ready now. */ ready: Id[] } | { ok: false; error: 'full'; /** The documents that are full, such as courses. */ documents: string[] } | { ok: false; error: 'overNotAllowed' } | { ok: false; error: 'changed' }

/**
 * What the team decides about the place of a response: give one to someone who
 * waits or was canceled, or cancel it. The answers stay either way. Callers
 * check first whether the user may change this response.
 *
 * To give a place, the response is marked first. Only one person can do that,
 * nobody can cancel it until it's decided, and `settleStarted` sees where to go
 * on when the server stops halfway.
 *
 * `hold` is for places that are only kept until someone has paid. Then nothing
 * changes if anything about the payment did since it was decided: `revision` is
 * the one that was looked at. Without it, the place no longer depends on that.
 * Whoever comes back to such a place gets it only if nobody waits for it.
 * Either way the revision goes up, so that whoever is about to change the
 * payment has to look again.
 */
export async function changeBooking(context: FormsContext, payload: Payload, id: Id, wanted: 'confirmed' | 'canceled', { over = false, req, hold }: { over?: Over; req: PayloadRequest; hold?: { from: 'held' | 'ended'; to: 'held' | 'ended' | null; revision: number } }): Promise<BookingResult> {
  const { responses } = context.slugs
  const changed = { ok: false, error: 'changed' } as const
  const first = await lookAgain(context, payload, id)
  if (!first || first.form === null || first.state === 'open' || first.state === 'cancelled') return changed
  const { form } = first
  // It was accepted a moment ago, or the server stopped before it was done with it.
  if (first.state === 'granting') await settleGrant(context, payload, first)
  else if (first.state) await complete(context, payload, first)
  await openRegister(context, payload, form)

  const own = await startSteps(req)
  const inside = own ? req : undefined
  const change = async (): Promise<BookingResult> => {
    const now = await lookAgain(context, payload, id, inside)
    if (!now || now.state) return changed
    const booking = now.booking ?? null
    const revision = hold?.revision ?? now.paymentRevision ?? 0
    /** Changes the response only if nobody else did in the meantime. */
    const write = (data: Record<string, unknown>) =>
      updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { exists: false } }, booking ? { booking: { equals: booking } } : { booking: { exists: false } },
        ...(now.payment ? [{ paymentRevision: { equals: revision } }] : []), ...(hold ? [{ paymentHold: { equals: hold.from } }] : [])] }, { ...data, ...(now.payment && { paymentRevision: revision + 1 }) }, inside)
    const paymentHold = context.options.payments ? { paymentHold: hold?.to ?? null } : {}

    if (wanted === 'canceled') {
      if (booking === 'canceled') {
        // From now on it's the team's decision, and paying again doesn't bring the place back.
        if (now.payment && !hold && !(await write(paymentHold))) return changed
        return { ok: true, booking, ready: [] }
      }
      // First the response, so that nobody who counts them gives it its place again.
      if (!(await write({ booking: 'canceled', ...paymentHold, ...await keepAmount(context, payload, { form, id }, inside) }))) return changed
      const only = await placeFrom(context, payload, { form, id }, inside)
      // Someone may be giving it a new place already. Then the old one is theirs.
      const after = await lookAgain(context, payload, id, inside)
      if (!after || (after.booking === 'canceled' && !after.state)) await givePlacesBack(context, payload, { form, id, only }, inside)
      return { ok: true, booking: 'canceled', ready: [] }
    }
    // Without a booking, it was sent before the form could be full, and has a place.
    if (booking === 'confirmed' || booking === null) return { ok: true, booking: 'confirmed', ready: [] }
    const turn = newId()
    const { now: followUps, later } = dueNow(now.later ?? [], { booking: 'confirmed', payment: now.payment })
    const grant: StartedResponse = { ...now, state: 'granting', turn, todo: { files: [], followUps, later, hold: hold?.to === 'held' ? 'held' : null, at: Date.now() } }
    if (!(await write({ state: grant.state, turn, todo: grant.todo }))) return changed
    const granted = await grantPlaces(context, payload, { form, id, turn, over, behind: hold !== undefined }, inside)
    const ready = await settleGrant(context, payload, grant, { decided: granted.ok, req: inside })
    if (ready) return { ok: true, booking: 'confirmed', ready }
    return granted.ok ? changed : granted.denied ? { ok: false, error: 'overNotAllowed' } : { ok: false, error: 'full', documents: granted.exceeded ?? [] }
  }
  try {
    const result = await change()
    if (own) await (result.ok ? commitTransaction(req) : killTransaction(req))
    return result
  } catch (error) {
    if (own) await killTransaction(req)
    throw error
  }
}
