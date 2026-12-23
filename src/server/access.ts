import type { Access, PayloadRequest, Where } from 'payload'
import type { FormsContext } from './options.js'

/** Turns a condition on forms into one on what belongs to them. */
export function ofForm(where: Where): Where {
  return Object.fromEntries(Object.entries(where).map(([key, value]) =>
    (/^(and|or)$/i.test(key) && Array.isArray(value) ? [key, value.map(ofForm)] : [`form.${key}`, value]))) as Where
}

/**
 * What belongs to a form is open to those who may do the same with the form.
 * It asks the finished collection, so rules count whoever added them: the
 * plugin's options, the site, or a plugin that keeps tenants apart.
 */
export const likeForm = ({ slugs }: FormsContext, operation: 'read' | 'update' | 'delete'): Access => async ({ req }) => {
  // Without an id: it would be the one of the response, and not of the form.
  const allowed = await req.payload.collections[slugs.forms]!.config.access[operation]({ req })
  return typeof allowed === 'object' ? ofForm(allowed) : allowed
}

/** Whether a form meets a condition. The condition is the site's own, so it may use any field. */
export async function formMatches({ slugs }: FormsContext, req: Pick<PayloadRequest, 'payload'> | PayloadRequest, id: number | string, where: Where): Promise<boolean> {
  const { totalDocs } = await req.payload.count({ collection: slugs.forms, where: { and: [{ id: { equals: id } }, where] }, overrideAccess: true, ...('context' in req && { req }) })
  return totalDocs > 0
}
