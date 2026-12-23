import { APIError, initTransaction, type Payload, type PayloadRequest } from 'payload'

/*
 * What is different on MongoDB.
 *
 * In a transaction, nobody waits there. When two change the same document, one
 * gets an error and has to start over with everything. A register that many
 * people want a place in would refuse most of them. A write that is alone does
 * wait. So what the plugin does in steps uses no transaction there. The steps
 * are made for databases without: see `StartedResponse`. Only a site's `save`
 * can't do without one: see `Starts`.
 */

export const isMongo = ({ db }: Payload): boolean => db.name === 'mongoose'

/** Payload 3 leaves something on the request also when the database has no transactions: a promise, or a copy of one. */
export const inTransaction = async (req: PayloadRequest): Promise<boolean> => ['string', 'number'].includes(typeof await req.transactionID)

/** Starts a transaction for something done in steps, where that helps. False when there is none, or someone else ends it. */
export const startSteps = async (req: PayloadRequest): Promise<boolean> => !isMongo(req.payload) && await initTransaction(req)

/** For Payload's own operations outside of a transaction. They would start one each. */
export const alone = (payload: Payload): { disableTransaction?: true } => (isMongo(payload) ? { disableTransaction: true } : {})

const coded = (error: unknown) => (error ?? {}) as { code?: unknown; errorLabels?: unknown; hasErrorLabel?: (label: string) => boolean }
/** Whether someone else is writing the same thing in another transaction, or did since this one began. */
export const isConflict = (error: unknown): boolean => coded(error).code === 112
/** Tells people about it. Whoever can start over still sees what it is. */
export const sayConflict = (message: string): APIError => Object.assign(new APIError(message, 409, null, true), { code: 112 })
/** Whether MongoDB undid a whole transaction, and says that it can work the next time. */
export const canStartOver = (error: unknown): boolean => {
  const { errorLabels, hasErrorLabel } = coded(error)
  return isConflict(error) || (typeof hasErrorLabel === 'function' ? hasErrorLabel.call(error, 'TransientTransactionError') : Array.isArray(errorLabels) && errorLabels.includes('TransientTransactionError'))
}
