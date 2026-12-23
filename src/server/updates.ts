import { validations, type Field, type FieldHook, type Validate } from 'payload'

/*
 * When Payload updates a document, it writes back everything it has read at the
 * start, not only what someone changed. A note that is saved in the inbox would
 * then undo what the server wrote down in the meantime, such as a payment or a
 * place. What is taken out here isn't written at all, so the database keeps what
 * it has. The server's own changes go through `updateIf`, which runs no hooks.
 *
 * A required field needs a default value here: on SQL databases, Payload can
 * write an update as an insert that turns into one, and that has to be complete.
 */

/** `leaveOut` says when an update leaves a field as it is in the database. */
function guard<Named extends Field>(field: Named, leaveOut: (args: Parameters<FieldHook>[0]) => boolean): Named {
  const { type, required, validate, hooks } = field as { type: keyof typeof validations; required?: boolean; validate?: Validate; hooks?: { beforeChange?: FieldHook[] } }
  const check = (validate ?? validations[type]) as Validate
  const hook: FieldHook = (args) => { if (args.operation === 'update' && leaveOut(args)) delete args.siblingData[args.field.name!] }
  return {
    ...field,
    // Last, after everything that could still give it a value.
    hooks: { ...hooks, beforeChange: [...(hooks?.beforeChange ?? []), hook] },
    // It isn't missing when an update leaves it out.
    ...(required && { validate: ((value, options) => (value === undefined && options.operation === 'update' ? true : check(value, { ...field, ...options }))) as Validate }),
  }
}
const isSame = (one: unknown, other: unknown) => {
  const idOf = (value: unknown) => (value && typeof value === 'object' && 'id' in value ? value.id : value)
  return JSON.stringify(idOf(one) ?? null) === JSON.stringify(idOf(other) ?? null)
}

/** Only the server writes this. No update through Payload does, with or without access. */
export const serverOnly = <Named extends Field>(field: Named): Named => guard(field, () => true)

/** An update writes these only if one of them changes, and then all of them, because they belong together. */
export function onlyChanges<Named extends Field>(...fields: Named[]): Named[] {
  const names = fields.map((field) => (field as { name: string }).name)
  // Those that are gone already were the same.
  return fields.map((field) => guard(field, ({ siblingData, previousSiblingDoc }) => names.every((name) => !(name in siblingData) || isSame(siblingData[name], previousSiblingDoc?.[name]))))
}
