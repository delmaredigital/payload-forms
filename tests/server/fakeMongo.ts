import type { Connection } from 'mongoose'

/*
 * Just enough of a MongoDB server to run Payload's own adapter against, for
 * machines without one. It keeps documents as BSON, with the size limit and the
 * unique indexes, and gives up on transactions that get in each other's way, as
 * the server's documentation describes. It is written from that documentation,
 * so it shows what the plugin does with such answers. Whether a server gives
 * them takes `MONGODB_URL`.
 */

type Doc = Record<string, any>
interface Transaction { start?: number; ended?: 'committed' | 'aborted'; writes: Map<Row, Uint8Array | null>; done: Promise<void>; finish: () => void; busy?: boolean }
interface Row { versions: { at: number; data: Uint8Array | null }[]; lock?: Transaction }
interface Session { transaction?: Transaction; inTransaction(): boolean }
interface Table { rows: Map<string, Row>; unique: { paths: string[]; sparse: boolean }[] }
type Options = { session?: Session; projection?: Doc; sort?: Doc; limit?: number; skip?: number; returnDocument?: string; upsert?: boolean } | undefined

const isPlain = (value: unknown): value is Doc => typeof value === 'object' && value !== null && !Array.isArray(value) && !('_bsontype' in value) && !(value instanceof Date) && !(value instanceof RegExp)
/** Something that can be compared, and that tells an id from its text. */
const simple = (value: any): unknown => (value === undefined ? null : value instanceof Date ? value.getTime() : value?._bsontype === 'ObjectId' ? `ObjectId(${value.toHexString()})` : isPlain(value) || Array.isArray(value) ? JSON.stringify(value) : value)
/** All values at a path, those inside lists too. Empty when nothing is there. */
function valuesAt(value: any, path: string[]): unknown[] {
  if (!path.length) return Array.isArray(value) ? [value, ...value] : [value]
  if (Array.isArray(value)) return value.flatMap((item) => (isPlain(item) ? valuesAt(item, path) : []))
  return isPlain(value) && Object.hasOwn(value, path[0]!) ? valuesAt(value[path[0]!], path.slice(1)) : []
}
const kind = (value: any) => (value instanceof Date ? 'date' : value?._bsontype ?? typeof value)

function meets(found: unknown[], operator: string, wanted: any, all: Doc): boolean {
  const same = (one: unknown) => (found.length ? found : [null]).some((value) => (one instanceof RegExp ? typeof value === 'string' && one.test(value) : simple(value) === simple(one)))
  // Only values of one type are compared: a date is never less than nothing.
  const ordered = (test: (value: any, other: any) => boolean) => found.some((value) => kind(value) === kind(wanted) && test(simple(value), simple(wanted)))
  switch (operator) {
    case '$eq': return same(wanted)
    case '$ne': return !same(wanted)
    case '$in': return wanted.some(same)
    case '$nin': return !wanted.some(same)
    case '$gt': return ordered((a, b) => a > b)
    case '$gte': return ordered((a, b) => a >= b)
    case '$lt': return ordered((a, b) => a < b)
    case '$lte': return ordered((a, b) => a <= b)
    case '$exists': return found.length > 0 === Boolean(wanted)
    case '$regex': return found.some((value) => typeof value === 'string' && new RegExp(wanted, all.$options).test(value))
    case '$options': return true
    case '$not': return !Object.entries(wanted as Doc).every(([key, value]) => meets(found, key, value, wanted))
    default: throw new Error(`This stand-in for MongoDB doesn't know ${operator}.`)
  }
}
export const matches = (doc: Doc, filter: Doc): boolean => Object.entries(filter).every(([key, wanted]) => {
  if (key === '$and') return wanted.every((part: Doc) => matches(doc, part))
  if (key === '$or') return wanted.some((part: Doc) => matches(doc, part))
  if (key === '$nor') return !wanted.some((part: Doc) => matches(doc, part))
  if (key.startsWith('$')) throw new Error(`This stand-in for MongoDB doesn't know ${key}.`)
  const found = valuesAt(doc, key.split('.'))
  return isPlain(wanted) && Object.keys(wanted).some((name) => name.startsWith('$')) ? Object.entries(wanted).every(([operator, value]) => meets(found, operator, value, wanted)) : meets(found, '$eq', wanted, {})
})

const setAt = (doc: Doc, path: string, value: unknown) => {
  const parts = path.split('.')
  const last = parts.pop()!
  const parent = parts.reduce((at, part) => (at[part] ??= {}), doc)
  if (value === undefined) delete parent[last]
  else parent[last] = value
}
function change(doc: Doc, update: Doc) {
  for (const [operator, fields] of Object.entries(update)) for (const [path, value] of Object.entries(fields as Doc)) {
    if (operator === '$set') setAt(doc, path, value)
    else if (operator === '$unset') setAt(doc, path, undefined)
    else if (operator === '$inc') setAt(doc, path, (Number(valuesAt(doc, path.split('.'))[0]) || 0) + value)
    else if (operator === '$push') setAt(doc, path, [...(valuesAt(doc, path.split('.'))[0] as unknown[] ?? []), ...(value?.$each ?? [value])])
    else if (operator !== '$setOnInsert') throw new Error(`This stand-in for MongoDB doesn't know ${operator}.`)
  }
}
const project = (doc: Doc, projection?: Doc): Doc => {
  const kept = Object.entries(projection ?? {}).filter(([, on]) => on).map(([path]) => path)
  if (!kept.length) return doc
  const result: Doc = projection!._id === 0 ? {} : { _id: doc._id }
  for (const path of kept) { const [value] = valuesAt(doc, path.split('.')); if (value !== undefined) setAt(result, path, value) }
  return result
}

/** Puts the stand-in in place of a connection's server. `transactions` as with a replica set. */
export function fakeMongo(connection: Connection, { transactions = false, strict = false } = {}) {
  const { BSON, MongoServerError } = connection.base.mongo
  let clock = 0

  const fail = (code: number, message: string, labels: string[] = [], more: Doc = {}) => new MongoServerError({ message, code, errorLabels: labels, ...more })
  const conflict = () => fail(112, 'WriteConflict error: this operation conflicted with another operation. Please retry your operation or multi-document transaction.', ['TransientTransactionError'])
  const pack = (doc: Doc) => {
    // The driver's own settings: something undefined becomes null.
    const data = BSON.serialize(doc, { ignoreUndefined: false })
    if (data.byteLength > 16 * 1024 * 1024) throw fail(10334, `BSONObj size: ${data.byteLength} is invalid. Size must be between 0 and 16793600(16MB)`)
    return data
  }
  const unpack = (data: Uint8Array) => BSON.deserialize(data) as Doc

  const end = (transaction: Transaction, how: 'committed' | 'aborted') => {
    if (how === 'committed') { clock++; for (const [row, data] of transaction.writes) row.versions.push({ at: clock, data }) }
    for (const row of transaction.writes.keys()) delete row.lock
    transaction.ended = how
    transaction.finish()
  }
  const visible = (row: Row, transaction?: Transaction): Doc | null => {
    const data = transaction?.writes.has(row) ? transaction.writes.get(row) : row.versions.findLast(({ at }) => !transaction || at <= transaction.start!)?.data
    return data ? unpack(data) : null
  }

  /** Runs one operation. An error ends the transaction it is in, and one that is alone waits for others. */
  async function run<Result>(session: Session | undefined, work: (transaction: Transaction | undefined, wait: (row: Row) => void) => Result): Promise<Result> {
    const transaction = session?.transaction
    // The driver doesn't support this, though Payload does it when it deletes several documents. `strict` shows whether the plugin does.
    if (strict && transaction?.busy) throw new Error('Two operations at once in one transaction.')
    if (transaction) transaction.busy = true
    await new Promise((done) => setImmediate(done))
    if (transaction) transaction.busy = false
    if (transaction?.ended) throw fail(251, 'Given transaction number does not match any in-progress transactions.', ['TransientTransactionError'])
    if (transaction) transaction.start ??= clock
    for (;;) {
      let busy: Transaction | undefined
      try {
        return work(transaction, (row) => {
          if (!row.lock || row.lock === transaction) return
          if (transaction) throw conflict()
          busy = row.lock
          throw busy
        })
      } catch (error) {
        if (!busy || error !== busy) { if (transaction) end(transaction, 'aborted'); throw error }
        await busy.done
      }
    }
  }
  const write = (table: Table, row: Row, doc: Doc | null, transaction: Transaction | undefined, wait: (row: Row) => void) => {
    wait(row)
    if (transaction && (row.versions.at(-1)?.at ?? 0) > transaction.start!) throw conflict()
    const data = doc && pack(doc)
    if (doc) {
      for (const { paths, sparse } of table.unique) {
        const key = (one: Doc) => JSON.stringify(paths.map((path) => simple(valuesAt(one, path.split('.'))[0])))
        if (sparse && paths.every((path) => !valuesAt(doc, path.split('.')).length)) continue
        for (const other of table.rows.values()) {
          if (other === row) continue
          const theirs = other.lock && other.lock !== transaction ? other.lock.writes.get(other) : undefined
          if (theirs && key(unpack(theirs)) === key(doc)) wait(other)
          const newest = transaction?.writes.has(other) ? transaction.writes.get(other) : other.versions.at(-1)?.data
          if (!newest || key(unpack(newest)) !== key(doc)) continue
          if (transaction && !transaction.writes.has(other) && other.versions.at(-1)!.at > transaction.start!) throw conflict()
          throw fail(11000, `E11000 duplicate key error index: ${paths.join('_1_')}_1 dup key`, [], { keyValue: Object.fromEntries(paths.map((path) => [path, valuesAt(doc, path.split('.'))[0]])) })
        }
      }
    }
    if (transaction) { row.lock = transaction; transaction.writes.set(row, data) } else row.versions.push({ at: ++clock, data })
  }

  function driver(table: Table) {
    const search = (filter: Doc, { sort, skip = 0, limit = 0 }: NonNullable<Options> = {}, transaction?: Transaction) => {
      const found = [...table.rows.values()].flatMap((row) => { const doc = visible(row, transaction); return doc && matches(doc, filter) ? [{ row, doc }] : [] })
      const order = Object.entries(sort ?? {}).map(([path, way]) => [path.split('.'), way === 'desc' || Number(way) < 0 ? -1 : 1] as const)
      found.sort((a, b) => {
        for (const [path, way] of order) {
          const [one, other] = [simple(valuesAt(a.doc, path)[0]), simple(valuesAt(b.doc, path)[0])] as any[]
          if (one !== other) return (one === null ? -1 : other === null ? 1 : one < other ? -1 : 1) * way
        }
        return 0
      })
      return found.slice(skip, limit ? skip + limit : undefined)
    }
    const insert = (doc: Doc, transaction: Transaction | undefined, wait: (row: Row) => void) => {
      const id = `${typeof doc._id}:${String(simple(doc._id))}`
      const row = table.rows.get(id) ?? { versions: [] }
      wait(row)
      if (visible(row, transaction)) throw fail(11000, 'E11000 duplicate key error index: _id_ dup key', [], { keyValue: { _id: doc._id } })
      write(table, row, unpack(pack(doc)), transaction, wait)
      table.rows.set(id, row)
    }
    const update = (one: boolean) => async (filter: Doc, changes: Doc, options: Options) => run(options?.session, (transaction, wait) => {
      const found = search(filter, { ...options, limit: one ? 1 : 0 }, transaction)
      const changed = found.map(({ row, doc }) => { change(doc, unpack(pack(changes))); return { row, doc } })
      for (const { row } of changed) wait(row)
      for (const { row, doc } of changed) write(table, row, doc, transaction, wait)
      return changed.map(({ doc }) => doc)
    })
    const remove = (one: boolean) => async (filter: Doc, options: Options) => run(options?.session, (transaction, wait) => {
      const found = search(filter, { ...options, limit: one ? 1 : 0 }, transaction)
      for (const { row } of found) wait(row)
      for (const { row } of found) write(table, row, null, transaction, wait)
      return found.map(({ doc }) => doc)
    })
    const read = (filter: Doc, options: Options) => run(options?.session, (transaction) => search(filter, options, transaction).map(({ doc }) => project(doc, options?.projection)))
    const operations: Record<string, (...args: any[]) => any> = {
      find: (filter, options) => ({ toArray: () => read(filter, options) }),
      findOne: async (filter, options) => (await read(filter, { ...options, limit: 1 }))[0] ?? null,
      countDocuments: async (filter, options) => (await read(filter, options)).length,
      estimatedDocumentCount: async (options) => {
        // Payload counts like this when there is no `where`.
        if (options?.session?.transaction) { end(options.session.transaction, 'aborted'); throw fail(263, 'Cannot run \'count\' in a multi-document transaction.') }
        return (await read({}, {})).length
      },
      insertOne: (doc, options) => run(options?.session, (transaction, wait) => { insert(doc, transaction, wait); return { acknowledged: true, insertedId: doc._id } }),
      findOneAndUpdate: async (filter, changes, options) => { if (options?.upsert) throw new Error('This stand-in for MongoDB can’t upsert.'); const [doc] = await update(true)(filter, changes, options); return doc ? project(doc, options?.projection) : null },
      updateOne: async (...args) => { const { length } = await update(true)(...args as [Doc, Doc, Options]); return { acknowledged: true, matchedCount: length, modifiedCount: length } },
      updateMany: async (...args) => { const { length } = await update(false)(...args as [Doc, Doc, Options]); return { acknowledged: true, matchedCount: length, modifiedCount: length } },
      findOneAndDelete: async (filter, options) => (await remove(true)(filter, options))[0] ?? null,
      deleteOne: async (filter, options) => ({ acknowledged: true, deletedCount: (await remove(true)(filter, options)).length }),
      deleteMany: async (filter, options) => ({ acknowledged: true, deletedCount: (await remove(false)(filter, options)).length }),
    }
    return operations
  }

  // A class like the driver's: Mongoose copies plain objects.
  class FakeSession implements Session {
    hasEnded = false
    transaction?: Transaction
    inTransaction() { return this.transaction !== undefined }
    startTransaction() { let finish = () => {}; const done = new Promise<void>((resolve) => { finish = resolve }); this.transaction = { writes: new Map(), done, finish } }
    async commitTransaction() {
      const { transaction } = this
      delete this.transaction
      await new Promise((done) => setImmediate(done))
      if (transaction?.ended) throw fail(251, 'Transaction has been aborted.', ['TransientTransactionError'])
      if (transaction) end(transaction, 'committed')
    }
    async abortTransaction() { const { transaction } = this; delete this.transaction; if (transaction && !transaction.ended) end(transaction, 'aborted') }
    async endSession() { this.hasEnded = true }
  }
  Object.assign(connection, {
    close: async () => {},
    // By then, Payload has made its models.
    openUri: async () => {
      for (const model of Object.values(connection.models)) {
        const unique = model.schema.indexes().flatMap(([fields, options]) => (options?.unique ? [{ paths: Object.keys(fields), sparse: Boolean(options.sparse) }] : []))
        Object.assign(model.collection, driver({ rows: new Map(), unique }))
      }
      return connection
    },
    getClient: () => ({ options: transactions ? { replicaSet: 'fake' } : {}, startSession: () => new FakeSession() }),
  })
}
