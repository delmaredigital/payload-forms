import { addDataAndFileToRequest, APIError, type Endpoint, type PayloadHandler, type PayloadRequest } from 'payload'
import { canStartOver, isMongo, sayConflict } from './mongo.js'
import { Starts, Undone } from './together.js'

/*
 * In a transaction on MongoDB, Payload can't save or delete something that
 * anyone changed since it read it. For a response that is often the server
 * itself, for example while its follow-ups go out. Nothing is lost, but whoever
 * saved a note would get an error and could only press the button again. This
 * does it for them, with everything from the start: rules, checks and hooks.
 *
 * GraphQL and the Local API don't come by here. Their callers see the error.
 */

const ROUTES = [['patch', '/:id'], ['patch', '/'], ['delete', '/:id'], ['delete', '/']] as const

/** Payload's own routes for saving and deleting, which begin again when they have to. */
export const saveAgain = (slug: string): Endpoint[] => ROUTES.map(([method, path]) => {
  const handler: PayloadHandler = async (req) => {
    const { endpoints } = req.payload.collections[slug as never]!.config as { endpoints: false | Endpoint[] }
    // The next one for the same thing: Payload's, or one that the site has put before it.
    const rest = (endpoints || []).filter((endpoint) => endpoint.method === method && endpoint.path === path)
    const next = rest[rest.findIndex((endpoint) => endpoint.handler === handler) + 1]!
    return isMongo(req.payload) ? untilSaved(req, next.handler) : next.handler(req)
  }
  return { method, path, handler }
})

/** With many at once, Payload only says that something went wrong with some. What is saved or gone already can be asked for again. */
async function isUnclear(reply: Response): Promise<boolean> {
  if (reply.status !== 400) return false
  const { errors } = await reply.clone().json() as { errors?: { isPublic?: boolean }[] }
  return Boolean(errors?.some(({ isPublic }) => isPublic === false))
}

async function untilSaved(req: PayloadRequest, save: PayloadHandler): Promise<Response> {
  // Someone is looking at a button. Hardly anything takes more than a second. With many at once, Payload hides what
  // the matter was: the database only says that it gave up on the transaction, and that can happen a few times.
  const starts = new Starts(req.payload, 5_000, 10)
  // What was sent can be read only once. Without a body, Payload takes what is there.
  await addDataAndFileToRequest(req)
  Object.defineProperty(req, 'body', { value: null, configurable: true })
  const { data, context } = req
  for (;;) {
    // Hooks can change both.
    Object.assign(req, { data: structuredClone(data), context: { ...context } })
    try {
      const reply = await save(req)
      if (!starts.mayBeHidden || !(await isUnclear(reply)) || !(await starts.again(new Undone()))) return reply
    } catch (error) {
      if (await starts.again(error)) continue
      // Those of the plugin say themselves what is going on.
      throw canStartOver(error) && !(error instanceof APIError) ? sayConflict('Someone else changed this at the same moment. Try again.') : error
    }
  }
}
