import type { ServerExtension } from '@delmaredigital/payload-forms'
import type { Access } from 'payload'
import { check, NAME, rolesOf, type Settings } from './shared.ts'

/** Payload's default would be anyone who is signed in, customers included. */
const team: Access = ({ req }) => Boolean(req.user) && req.user?.collection === req.payload.config.admin.user

/**
 * An example of an extension that uses most of what there is. Editors say which
 * questions are about the person. Whoever sends the form is then added to
 * People, once per address, and the inbox shows who it was.
 */
export const people = ({ admin }: { admin?: string } = {}): ServerExtension<Settings> => ({
  name: NAME,
  admin,
  check,
  config: (config) => ({
    ...config,
    collections: [...(config.collections ?? []), {
      slug: 'people', admin: { useAsTitle: 'name' }, access: { create: () => false, read: team, update: team, delete: team },
      fields: [{ name: 'name', type: 'text' }, 
        // Text, because Payload's own email field refuses some addresses the form has accepted.
        { name: 'email', type: 'text', required: true, unique: true }, { name: 'phone', type: 'text' }],
    }],
  }),
  actions: [{
    name: 'save-person', label: 'Add to people', hidden: true, transaction: true,
    inputs: [{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', required: true }, { name: 'phone', label: 'Phone' }],
    run: async ({ payload, req, inputs }) => {
      const email = String(inputs.email).toLowerCase()
      // Runs after the visitor is gone, so no user is signed in. It touches only this one person.
      const full = { collection: 'people', depth: 0, overrideAccess: true, req } as const
      const { docs: [known] } = await payload.find({ ...full, limit: 1, pagination: false, where: { email: { equals: email } } } as never) as unknown as { docs: { id: number }[] }
      // Anyone can type someone else's address, so a person who is known stays as they are. Two at the
      // same moment can't both be new: the address is unique, and the second one is tried again.
      const person = known ?? await payload.create({ ...full, data: { ...inputs, email } } as never) as unknown as { id: number }
      return { record: { collection: 'people', id: person.id } }
    },
  }],
  followUps: ({ definition, settings }) => {
    if (!settings?.save) return []
    const roles = rolesOf(definition)
    const email = roles.find(({ role }) => role === 'email')!.question.id
    return [{
      id: 'save-person', type: 'action', action: 'save-person', inputs: Object.fromEntries(roles.map(({ role, question }) => [role, question.id])),
      when: { match: 'all', conditions: [{ question: email, operator: 'answered' }] },
    }]
  },
})
