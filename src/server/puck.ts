import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Payload, PayloadRequest, Where } from 'payload'
import { setSealCheck, type LoadedForm } from '../core/loaded.js'
import { isRecord } from '../core/util.js'
import type { LiveForm } from './options.js'
import { getLiveForm } from './plugin.js'

const KEY = Symbol.for('@delmaredigital/payload-forms/seal')

/**
 * Loads the forms a page uses, for `<FormsProvider forms={…}>`. Pages then
 * arrive with their forms instead of loading them in the browser. Takes Puck's
 * data, and the blocks and rich text of Payload with `formBlock`. It does not
 * run `access.respond`: leave it out for forms not everyone may open. For
 * `where`, see `getLiveForm`: page data can name any form.
 */
export async function getFormsInPage(payload: Payload, data: unknown, { block, req, where }: { /** The name the block has in your config. Default: `Form` in Puck, `form` in Payload. */ block?: string; req?: PayloadRequest; where?: Where } = {}): Promise<Record<string, LiveForm>> {
  const ids = new Set<string | number>()
  const look = (value: unknown, depth: number): void => {
    // Page data is written by editors and can be anything.
    if (depth > 60 || ids.size >= 20) return
    if (Array.isArray(value)) return value.forEach((item) => look(item, depth + 1))
    if (!isRecord(value)) return
    const chosen = value.type === (block ?? 'Form') && isRecord(value.props) ? value.props.form : value.blockType === (block ?? 'form') ? value.form : undefined
    const id = isRecord(chosen) ? chosen.id : value.blockType === undefined ? undefined : chosen
    if (typeof id === 'string' || typeof id === 'number') ids.add(id)
    Object.values(value).forEach((item) => look(item, depth + 1))
  }
  look(data, 0)
  const forms = await Promise.all([...ids].map(async (id) => [String(id), await getLiveForm(payload, id, { req, where })] as const))
  return Object.fromEntries(forms.filter((entry): entry is readonly [string, LiveForm] => entry[1] !== null))
}

// A new one with every start: a page that is kept for longer than that loads its forms in the browser.
const shared = globalThis as { [KEY]?: Buffer }
const key = () => (shared[KEY] ??= randomBytes(32))
const sealOf = (form: unknown) => createHmac('sha256', key()).update(JSON.stringify(form)).digest()
const seal = (form: LiveForm): LoadedForm => ({ form, seal: sealOf(form).toString('base64url') })
setSealCheck((loaded) => {
  if (!isRecord(loaded) || !isRecord(loaded.form) || typeof loaded.seal !== 'string') return
  const [given, right] = [Buffer.from(loaded.seal, 'base64url'), sealOf(loaded.form)]
  return given.length === right.length && timingSafeEqual(given, right) ? loaded.form : undefined
})

/** What payload-puck gives an integration. Written out here, so this package works without it. */
interface PuckForms {
  name: string
  blocks: string[]
  resolve(data: object, context: { payload: Payload; dependsOn?(...collections: string[]): void }): Promise<object>
}

/**
 * Puts the forms of a Puck page into their blocks, so they arrive with the page. payload-puck 0.20 runs it for the
 * site and for its Preview. More than 20 forms on a page, and those nobody can fill in, are left to the browser.
 */
export const puckForms = (block: string, collections: readonly string[]): PuckForms => ({
  name: 'payload-forms',
  blocks: [block],
  async resolve(data, { payload, dependsOn }) {
    // Also when no form can be filled in: the next change can open one.
    dependsOn?.(...collections)
    const forms = await getFormsInPage(payload, data, { block })
    const fill = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(fill)
      if (!isRecord(value)) return value
      const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]))
      if (value.type !== block || !isRecord(copy.props)) return copy
      // Whatever the page has stored there is not from here.
      const { loaded: _, ...props } = copy.props
      const id = isRecord(props.form) ? props.form.id : props.form
      const form = typeof id === 'string' || typeof id === 'number' ? forms[String(id)] : undefined
      return { ...copy, props: form ? { ...props, loaded: seal(form) } : props }
    }
    return fill(data) as object
  },
})
