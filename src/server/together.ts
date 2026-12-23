import type { Payload, PayloadRequest } from 'payload'
import { canStartOver, isConflict, isMongo } from './mongo.js'
import type { FormsPluginOptions } from './options.js'
import { PATIENCE, pause } from './places.js'

export const savesTogether = ({ submissions, extensions }: FormsPluginOptions): boolean => Boolean(submissions?.save || extensions?.some(({ save }) => save))

export class Undone extends Error {
  override message = 'an operation in `save` failed, which undid everything.'
}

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
      if (name === 'transactionID' && target.transactionID !== transactionID) throw new Undone()
      return Reflect.get(target, name, target)
    },
    set: (target, name, value) => Reflect.set(target, name, value, target),
  })
}

/** Fails unless the response is still there in its transaction. Not every way to end one shows on the request. */
export async function assertTogether(payload: Payload, req: PayloadRequest, transactionID: PayloadRequest['transactionID'], stored: () => Promise<boolean>): Promise<void> {
  const { sessions } = payload.db
  // The database can have given up on it too. Then it refuses the question itself.
  if (req.transactionID !== transactionID || (sessions && !sessions[String(transactionID)]) || !(await stored())) throw new Undone()
}

/** How often to begin when nobody can say why it was undone. */
const UNCLEAR = 3
/**
 * In a transaction on MongoDB, whoever finds that someone else is writing the
 * same thing gets an error, and has to begin again with everything. The other
 * databases let them wait.
 */
export class Starts {
  private readonly until: number
  private count = 0
  private unclear = 1
  constructor(private readonly payload: Payload, patience = PATIENCE, private readonly most = UNCLEAR) { this.until = Date.now() + patience }
  /** `save` can catch such an error and go on, or take it for something else. A real problem is still there the next time. */
  get mayBeHidden() { return isMongo(this.payload) && this.unclear < this.most }
  /** Whether to begin again after an error. Waits a moment before. */
  async again(error: unknown): Promise<boolean> {
    if (!isMongo(this.payload) || Date.now() > this.until) return false
    if (!isConflict(error) && (!(error instanceof Undone || canStartOver(error)) || this.unclear++ >= this.most)) return false
    await pause(this.count++)
    return true
  }
}
