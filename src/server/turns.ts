import type { Payload } from 'payload'

const last = new WeakMap<object, Promise<unknown>>()

/**
 * On SQLite with transactions, one after the other: a second writer isn't told
 * to wait but fails, and can leave the database locked for everybody. That only
 * helps within one server, which is all that SQLite is for. Never call it from
 * work that is waiting for its own turn. Everywhere else, work starts right away.
 */
export function inTurn<Result>({ db }: Payload, work: () => Promise<Result>): Promise<Result> {
  if (db.name !== 'sqlite' || !(db as { transactionOptions?: unknown }).transactionOptions) return work()
  const mine = (last.get(db) ?? Promise.resolve()).then(work)
  last.set(db, mine.catch(() => {}))
  return mine
}
