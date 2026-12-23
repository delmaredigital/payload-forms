import { commitTransaction, initTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'
import { newId } from './ids.js'
import type { FormsContext } from './options.js'
import { givePlacesBack, grantPlaces, openRegister, placeFrom, type Booking } from './places.js'
import type { PlannedFollowUp } from './followUps.js'
import { complete, type StartedResponse } from './responses.js'
import { updateIf } from './updateIf.js'

type Id = number | string
type Stored = Omit<StartedResponse, 'form'> & { form: Id | null; later?: PlannedFollowUp[] | null }
export type BookingResult = { ok: true; booking: Booking; /** Follow-ups that are ready now. */ ready: Id[] } | { ok: false; error: 'full'; full: string[] } | { ok: false; error: 'changed' }

/**
 * What the team decides about the place of a response: give one to someone who
 * waits or was canceled, or cancel it. The answers stay either way. Callers
 * check first whether the user may change this response.
 */
export async function changeBooking(context: FormsContext, payload: Payload, id: Id, wanted: 'confirmed' | 'canceled', { over = false, req }: { over?: boolean; req: PayloadRequest }): Promise<BookingResult> {
  const { responses } = context.slugs
  const look = async (inside?: PayloadRequest) => await payload.findByID({ collection: responses, id, depth: 0, disableErrors: true, showHiddenFields: true, overrideAccess: true, req: inside, select: { form: true, state: true, todo: true, turn: true, booking: true, later: true } as never }) as unknown as Stored | null
  const changed = { ok: false, error: 'changed' } as const
  const first = await look()
  if (!first || first.form === null || first.state === 'open' || first.state === 'cancelled') return changed
  const { form } = first
  // It was accepted a moment ago, or the server stopped before it was done with it.
  if (first.state) await complete(context, payload, first as StartedResponse)
  await openRegister(context, payload, form)

  const own = await initTransaction(req)
  const inside = own ? req : undefined
  try {
    const now = await look(inside)
    if (!now || now.state) { if (own) await killTransaction(req); return changed }
    const booking = now.booking ?? null
    const as = (value: Booking | null) => (value ? { booking: { equals: value } } : { booking: { exists: false } })
    /** Changes the response only if nobody else did in the meantime. */
    const write = (data: Record<string, unknown>) => updateIf(payload, responses, { and: [{ id: { equals: id } }, { state: { exists: false } }, as(booking)] }, data, inside)
    let result: BookingResult
    if (wanted === 'canceled') {
      const only = await placeFrom(context, payload, { form, id }, inside)
      if (booking === 'canceled') result = { ok: true, booking, ready: [] }
      // First the response, so that nobody who counts them gives it its place again.
      else if (!(await write({ booking: 'canceled' }))) result = changed
      else {
        // Someone may have given it a new place already. That one isn't ours to take.
        await givePlacesBack(context, payload, { form, id, only }, inside)
        result = { ok: true, booking: 'canceled', ready: [] }
      }
    } else if (booking === 'confirmed' || booking === null) result = { ok: true, booking: 'confirmed', ready: [] }
    else {
      // Reserves the response before the register, in the order in which deleting one does it.
      if (own && !(await write({ booking }))) { await killTransaction(req); return changed }
      const turn = newId()
      const granted = await grantPlaces(context, payload, { form, id, turn, over }, inside)
      if (!granted.ok) { if (own) await killTransaction(req); return { ok: false, error: 'full', full: granted.full } }
      const next = { state: 'accepted' as const, turn, booking: 'confirmed' as const, todo: { files: [] as Id[], followUps: now.later ?? [] }, later: null }
      if (await write(next)) {
        if (!inside) {
          // Another attempt may have taken its place back in between, and it was the same place.
          await grantPlaces(context, payload, { form, id, turn, sure: true })
          // Canceled right after? Then whoever did that may have looked before this was written.
          if ((await look())?.booking !== 'confirmed') {
            await givePlacesBack(context, payload, { form, id, only: { turn } })
            return changed
          }
        }
        const done = await complete(context, payload, { id, form, ...next }, inside ? { req: inside } : {})
        result = { ok: true, booking: 'confirmed', ready: 'ready' in done ? done.ready : [] }
      } else {
        await givePlacesBack(context, payload, { form, id, only: { turn } }, inside)
        result = changed
      }
    }
    if (own) await commitTransaction(req)
    return result
  } catch (error) {
    if (own) await killTransaction(req)
    throw error
  }
}
