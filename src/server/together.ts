import type { Payload, PayloadRequest } from 'payload'
import type { FormsPluginOptions } from './options.js'

export const savesTogether = ({ submissions, extensions }: FormsPluginOptions): boolean => Boolean(submissions?.save || extensions?.some(({ save }) => save))

const UNDONE = 'an operation in `save` failed, which undid everything.'

/**
 * The request for the site's own `save`. Payload ends the whole transaction when
 * one of its operations fails, and starts a new one for whatever comes next.
 * Someone who catches the error, to update a record instead of creating it, would
 * so store that record without its response. From then on, this request refuses.
 */
export function forSaving(req: PayloadRequest): PayloadRequest {
  const { transactionID } = req
  return new Proxy(req, {
    // The request itself as the receiver: it has private fields.
    get(target, name) {
      if (name === 'transactionID' && target.transactionID !== transactionID) throw new Error(UNDONE)
      return Reflect.get(target, name, target)
    },
    set: (target, name, value) => Reflect.set(target, name, value, target),
  })
}

/** Fails unless the response is still there in its transaction. Not every way to end one shows on the request. */
export async function assertTogether(payload: Payload, req: PayloadRequest, transactionID: PayloadRequest['transactionID'], stored: () => Promise<boolean>): Promise<void> {
  const { sessions } = payload.db
  // The database can have given up on it too. Then it refuses the question itself.
  if (req.transactionID !== transactionID || (sessions && !sessions[String(transactionID)]) || !(await stored())) throw new Error(UNDONE)
}
