import type { ExtensionCheck, FormDefinition } from '@delmaredigital/payload-forms/core'

/* Used on the server and in the browser, so nothing private belongs here. */

export const NAME = 'people'
export const ROLES = ['name', 'email', 'phone'] as const
export type Role = (typeof ROLES)[number]
/** What this keeps on a form. Kept private by payload-forms. */
export interface Settings { save?: boolean }
export const ROLE_TYPES: Record<Role, string> = { name: 'shortText', email: 'email', phone: 'phone' }

/** Which question asks for what about the person. */
export const rolesOf = (definition: FormDefinition) =>
  definition.pages.flatMap((page) => page.questions).flatMap((question) => {
    const role = question.extensions?.[NAME] as Role | undefined
    return role ? [{ role, question }] : []
  })

export const check: ExtensionCheck<Settings> = ({ definition, settings }) => {
  const roles = rolesOf(definition)
  return [
    ...roles.flatMap(({ role, question }, index) => [
      ...(ROLE_TYPES[role] === question.type ? [] : [{ id: question.id, message: `This kind of question can’t be the person’s ${role}.` }]),
      ...(roles.findIndex((other) => other.role === role) === index ? [] : [{ id: question.id, message: `Another question already asks for the person’s ${role}.` }]),
    ]),
    ...(settings?.save && !roles.some(({ role }) => role === 'email') ? [{ message: 'To save people, choose the question that asks for their email.' }] : []),
  ]
}
