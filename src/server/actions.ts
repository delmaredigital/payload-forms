import { PlainError } from './log.js'
import { isPicked } from './sources.js'
import { createHmac } from 'node:crypto'
import type { CollectionSlug, Payload, PayloadRequest } from 'payload'
import type { FormInfo } from './options.js'
import { picksIn } from '../core/chosen.js'
import { own } from '../core/util.js'
import type { ActionInfo, AnsweredQuestion, Answers, PaymentState } from '../core/index.js'

export interface ResponsePayment {
  state: PaymentState
  amount: number
  /** Such as `USD`. */
  currency: string
  refunded?: number
  /** No real money moved. */
  test: boolean
  /** What the payment service calls it, such as `pi_…` at Stripe. */
  reference?: string
  paidAt?: string
}
export interface ActionArgs<Settings = any> {
  payload: Payload
  /**
   * With `transaction: true`, pass this to Payload's operations: what they store
   * and the follow-up being done are then saved together, or not at all.
   */
  req: PayloadRequest
  form: FormInfo
  response: { id: number | string; createdAt: string; locale?: string; /** By question id. Choices are ids. Restricted answers are here too, and marked in `questions`. */ answers: Answers; /** In the order of the form, with the wording the visitor saw. */ questions: AnsweredQuestion[]; /** On forms that ask for money, when there was something to pay. As it stood when this try began. */ payment?: ResponsePayment }
  /**
   * The answers an editor connected to the action's inputs. Choices arrive as
   * their text, and a question without an answer is left out.
   */
  inputs: Record<string, unknown>
  /** The question behind each of the `inputs`. Everything else in `response.questions` is what the editor added to the form. */
  sources: Record<string, AnsweredQuestion>
  /** What the extension this action belongs to keeps on the form, as it was when the response came in. Undefined for actions of the site itself, and until an editor sets something. */
  settings: Settings | undefined
  /** The id stays the same when a delivery is tried again, so a receiver can tell. */
  delivery: { id: number | string; /** 1 for the first try. Counts every try, also those someone asked for. */ attempt: number }
}

/** Something a site lets editors do with responses. Throw to have it tried again later. */
export interface FormAction<Settings = any> extends ActionInfo {
  /**
   * For actions that only write to this site's database. Don't use it around slow requests to others.
   * On MongoDB, `run` can run more than once for one response: when someone else writes the same thing, it starts over.
   */
  transaction?: boolean
  run: (args: ActionArgs<Settings>) => Promise<void | { /** Linked from the response. */ record: { collection: string; id: number | string } }>
}

export interface WebhookOptions {
  /** Stays in stored forms, so don't change it later. */
  name: string
  label: string
  description?: string
  url: string
  /** Signs each request as described at standardwebhooks.com. `whsec_` and base64, or any text. */
  secret?: string
  headers?: Record<string, string>
  timeoutSeconds?: number
}

/** Sends each response as JSON to an address you set in code, so editors can't point your server elsewhere. */
export function webhook({ name, label, description, url, secret, headers, timeoutSeconds = 10 }: WebhookOptions): FormAction {
  if (!/^https?:\/\//.test(url)) throw new Error(`[payload-forms] The webhook "${name}" needs a full address, starting with https://.`)
  const key = secret && (secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret))
  return {
    name, label, description,
    run: async ({ form, response, delivery }) => {
      const id = `delivery_${delivery.id}`
      const timestamp = Math.floor(Date.now() / 1000)
      const body = JSON.stringify({
        type: 'form.response.created', timestamp: response.createdAt,
        data: { form: { id: form.id, title: form.title }, response: { id: response.id, locale: response.locale, answers: response.answers, questions: response.questions, ...(response.payment && { payment: response.payment }) } },
      })
      const reply = await fetch(url, {
        method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(timeoutSeconds * 1000),
        headers: {
          ...headers, 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(timestamp),
          ...(key && { 'webhook-signature': `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}` }),
        },
      })
      await reply.body?.cancel()
      if (!reply.ok) throw new PlainError(`The other side answered with status ${reply.status}.`)
    },
  }
}

export interface CreateRecordOptions {
  /** Stays in stored forms, so don't change it later. */
  name: string
  label: string
  description?: string
  collection: CollectionSlug
  /** The fields editors may fill. Nothing else in the collection can be reached. */
  fields: { name: string; label: string; required?: boolean }[]
  /**
   * A text field of the collection that keeps the id of the follow-up, best with
   * `unique: true`. On a database without transactions, such as SQLite by
   * default or MongoDB without a replica set, it stops a retry from creating
   * the same record again.
   */
  deliveryField?: string
  /** Changes or adds to what is stored, such as a status or a relationship to the response. */
  data?: (inputs: Record<string, unknown>, args: ActionArgs) => Record<string, unknown> | Promise<Record<string, unknown>>
}

/** The documents behind what was picked, for a relationship to their collection. Undefined for any other field. */
async function related({ payload, req }: ActionArgs, collection: CollectionSlug, name: string, { answer, chosen }: AnsweredQuestion): Promise<unknown> {
  const field = payload.collections[collection]?.config.flattenedFields.find((one) => one.name === name)
  if (!chosen || (field?.type !== 'relationship' && field?.type !== 'upload')) return
  const to = [field.relationTo].flat() as string[]
  // In the order of the answer. Postgres keeps an order of its own in JSON.
  const picked = picksIn(answer).flatMap((pick) => { const document = own(chosen, pick)?.document; return document ? [{ pick, document }] : [] })
  if (!picked.length || !picked.every(({ document }) => to.includes(document.relationTo))) return
  const found = new Map<string, unknown>()
  for (const { pick, document } of picked) {
    // This can run much later, and another course can have the number by then. Only the link is stored, nothing of the course.
    const doc = await payload.findByID({ collection: document.relationTo as CollectionSlug, id: document.value, depth: 0, trash: true, disableErrors: true, req, overrideAccess: true }) as { id: number | string; createdAt?: string } | null
    if (!doc || !isPicked(doc, pick)) throw new PlainError('What this person picked has been deleted, so the record can’t link to it.')
    // Two evenings of one course are one course.
    found.set(`${document.relationTo}/${document.value}`, Array.isArray(field.relationTo) ? document : document.value)
  }
  const all = [...found.values()]
  if (field.hasMany) return all
  if (all.length > 1) throw new PlainError('This person picked several, and the record has room for one.')
  return all[0]
}

/** Turns each response into a document in one of your collections. Where a field is a relationship to what people picked from a collection, it gets the document itself. */
export function createRecord({ name, label, description, collection, fields, deliveryField, data }: CreateRecordOptions): FormAction {
  return {
    name, label, description, inputs: fields, transaction: true,
    run: async (args) => {
      const { payload, req } = args
      const delivery = String(args.delivery.id)
      if (deliveryField) {
        // Only looks for the record this same follow-up made earlier.
        const { docs } = await payload.find({ collection, where: { [deliveryField]: { equals: delivery } }, limit: 1, depth: 0, pagination: false, req, overrideAccess: true })
        if (docs[0]) return { record: { collection, id: (docs[0] as { id: number | string }).id } }
      }
      const inputs = { ...args.inputs }
      for (const [field, source] of Object.entries(args.sources)) inputs[field] = await related(args, collection, field, source) ?? inputs[field]
      const values = data ? await data(inputs, { ...args, inputs }) : inputs
      const doc = await payload.create({
        collection, data: { ...values, ...(deliveryField && { [deliveryField]: delivery }) } as never, depth: 0, req,
        // There is no signed-in user behind a response. The site chose the collection and the fields in code.
        overrideAccess: true,
      })
      return { record: { collection, id: (doc as { id: number | string }).id } }
    },
  }
}
