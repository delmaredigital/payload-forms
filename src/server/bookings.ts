import { commitTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { newId } from './ids.js'
import { startSteps } from './mongo.js'
import type { FormsContext } from './options.js'
import { givePlacesBack, grantPlaces, openRegister, placeFrom, type Booking } from './places.js'
import { complete, lookAgain, settleGrant, type StartedResponse } from './responses.js'
import { updateIf } from './updateIf.js'

type Id = number | string
export type BookingResult = { ok: true; booking: Booking; /** Follow-ups that are ready now. */ ready: Id[] } | { ok: false; error: 'full' } | { ok: false; error: 'changed' }

/**
 * What the team decides about the place of a response: give one to someone who
 * waits or was canceled, or cancel it. The answers stay either way. Callers
 * check first whether the user may change this response.
 *
 * To give a place, the response is marked first. Only one person can do that,
 * nobody can cancel it until it's decided, and `settleStarted` sees where to go
 * on when the server stops halfway.
 */
export async function changeBooking(context: FormsContext, payload: Payload, id: Id, wanted: 'confirmed' | 'canceled', { over = false, req }: { over?: boolean; req: PayloadRequest }): Promise<BookingResult> {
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
    /** Changes the response only if nobody else did in the meantime. */
    const write = (data: Record<string, unknown>) =>
      updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { exists: false } }, booking ? { booking: { equals: booking } } : { booking: { exists: false } }] }, data, inside)

    if (wanted === 'canceled') {
      if (booking === 'canceled') return { ok: true, booking, ready: [] }
      // First the response, so that nobody who counts them gives it its place again.
      if (!(await write({ booking: 'canceled' }))) return changed
      const only = await placeFrom(context, payload, { form, id }, inside)
      // Someone may be giving it a new place already. Then the old one is theirs.
      const after = await lookAgain(context, payload, id, inside)
      if (!after || (after.booking === 'canceled' && !after.state)) await givePlacesBack(context, payload, { form, id, only }, inside)
      return { ok: true, booking: 'canceled', ready: [] }
    }
    // Without a booking, it was sent before the form could be full, and has a place.
    if (booking === 'confirmed' || booking === null) return { ok: true, booking: 'confirmed', ready: [] }
    const turn = newId()
    const grant: StartedResponse = { ...now, state: 'granting', turn, todo: { files: [], followUps: now.later ?? [], at: Date.now() } }
    if (!(await write({ state: grant.state, turn, todo: grant.todo }))) return changed
    const granted = await grantPlaces(context, payload, { form, id, turn, over }, inside)
    const ready = await settleGrant(context, payload, grant, { decided: granted.ok, req: inside })
    if (ready) return { ok: true, booking: 'confirmed', ready }
    return granted.ok ? changed : { ok: false, error: 'full' }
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
