import type { FieldHook, Payload } from 'payload'
import { extensionOf, misfits, VERSIONS, type Question, type QuestionTypes } from '../core/index.js'
import { isRecord, own } from '../core/util.js'
import { PlainError } from './log.js'
import type { ServerExtension } from './extensions.js'

/*
 * Extensions can change the shape of what they keep in forms. Each stored form
 * says which version every part of it has. What is older is brought up to date
 * when it is read, and stays as it was in the database until someone saves it:
 * published versions are never rewritten.
 */

type Extensions = readonly ServerExtension[]
type Known = { types: QuestionTypes; custom: ReadonlySet<string> }
type Stamps = Record<string, number>
/** Data without a number is from the time before numbers when it is read, and new when it is written. */
type Missing = 'first' | 'current'
const currentOf = ({ version = 1 }: ServerExtension) => version
const stampsOf = (value: unknown): Stamps => (isRecord(value) ? { ...(value as Stamps) } : {})
const questionsIn = (definition: Record<string, unknown>): Question[] =>
  (Array.isArray(definition.pages) ? definition.pages : []).flatMap((page) => (isRecord(page) && Array.isArray(page.questions) ? page.questions.filter(isRecord) : [])) as unknown as Question[]
const usedIn = (definition: Record<string, unknown>) =>
  new Set(questionsIn(definition).flatMap(({ type, extensions }) => [typeof type === 'string' ? extensionOf(type) : undefined, ...(isRecord(extensions) ? Object.keys(extensions) : [])]))

/** Works out the numbers, and lets `change` do the work for one extension at a time. */
function bring(extensions: Extensions, stamps: Stamps, uses: (name: string) => boolean, missing: Missing, change: (extension: ServerExtension, from: number) => void, payload?: Payload): Stamps {
  for (const extension of extensions) {
    const { name } = extension
    const current = currentOf(extension)
    // Nothing of it is left. Its old number must not count for what it adds later.
    if (!uses(name)) { delete stamps[name]; continue }
    const from = own(stamps, name) ?? (missing === 'current' ? current : 1)
    stamps[name] = from
    if (from >= current) continue
    try {
      change(extension, from)
      stamps[name] = current
    } catch (error) {
      // It keeps its old number, so `outdated` finds it and nothing works with data it doesn't understand.
      payload?.logger.error({ msg: `[payload-forms] the extension "${name}" could not bring its data from version ${from} to ${current}: ${error instanceof Error ? error.message : 'unknown error'}` })
    }
  }
  return stamps
}

/**
 * Only brings the data up to date. Whether it is right is another question: a
 * draft may be half finished, and is checked when it is published. With `known`
 * it is a published version. Then settings that a migration got wrong are not
 * used at all: past responses are read with them too.
 */
export function upgradeDefinition(extensions: Extensions, value: unknown, missing: Missing, payload?: Payload, known?: Known): unknown {
  if (!isRecord(value)) return value
  let definition = value
  const used = usedIn(value)
  const versions = bring(extensions, stampsOf(value.versions), (name) => used.has(name), missing, ({ name, migrate }, from) => {
    const next = structuredClone(definition)
    for (const question of questionsIn(next)) {
      if (migrate?.question && isRecord(question.extensions) && Object.hasOwn(question.extensions, name)) {
        const kept = migrate.question(question.extensions[name], from, question)
        if (kept === undefined || kept === null) delete question.extensions[name]
        else question.extensions[name] = kept
        if (!Object.keys(question.extensions).length) delete question.extensions
      }
      if (!migrate?.type || typeof question.type !== 'string' || extensionOf(question.type) !== name) continue
      try {
        const settings: unknown = migrate.type(structuredClone(question.settings ?? {}), from, question.type.slice(name.length + 1))
        // Forgetting to return them must not lose them.
        if (!isRecord(settings)) throw new Error(`"migrate.type" has to return the settings of "${question.type}".`)
        const [wrong] = known ? misfits({ pages: [{ id: 'one', questions: [{ ...question, settings }] }] }, known.types, known.custom) : []
        if (wrong) throw new Error(`the new settings are not valid: ${wrong}`)
        question.settings = settings
      } catch (error) {
        if (!known) throw error
        // The form closes, and the answers to its other questions stay readable.
        question.unreadable = 'its settings could not be brought up to date'
        // Only here, because the reason above is also kept with follow-ups.
        payload?.logger.error({ msg: `[payload-forms] the extension "${name}" could not bring the settings of "${question.id}" from version ${from} up to date: ${error instanceof Error ? error.message : 'unknown error'}` })
      }
    }
    // Only when all of it worked.
    definition = next
  }, payload)
  const { versions: _, ...rest } = definition
  return Object.keys(versions).length ? { ...rest, versions } : rest
}

export function upgradeSettings(extensions: Extensions, value: unknown, missing: Missing, payload?: Payload): unknown {
  if (!isRecord(value)) return value
  const { [VERSIONS]: given, ...data } = value
  const stamps = bring(extensions, stampsOf(given), (name) => Object.hasOwn(data, name), missing, ({ name, migrate }, from) => {
    if (migrate?.form) data[name] = migrate.form(structuredClone(data[name]), from)
  }, payload)
  return Object.keys(stamps).length ? { ...data, [VERSIONS]: stamps } : data
}

/** What a follow-up needs of its extension, written down with it. */
export interface KeptSettings { version: number; value: unknown }
export const keepSettings = (settings: unknown, name: string): KeptSettings | undefined => {
  if (!isRecord(settings) || !Object.hasOwn(settings, name)) return
  return { version: own(stampsOf(settings[VERSIONS]), name) ?? 1, value: settings[name] }
}
/** The same, as the extension wants it today. Throws when it can't be. */
export function readSettings(extension: ServerExtension | undefined, kept: unknown): unknown {
  if (!extension || !isRecord(kept)) return
  const { version, value } = kept as unknown as KeptSettings
  const current = currentOf(extension)
  if (version > current) throw new PlainError(`These settings are from version ${version} of the extension "${extension.name}", and this site has version ${current}.`)
  return version < current && extension.migrate?.form ? extension.migrate.form(structuredClone(value), version) : value
}

export const upgradeHooks = (extensions: Extensions, upgrade: typeof upgradeDefinition, known?: Known): { beforeValidate: FieldHook[]; afterRead: FieldHook[] } => ({
  beforeValidate: [({ value, req }) => upgrade(extensions, value, 'current', req.payload)],
  afterRead: [({ value, req }) => upgrade(extensions, value, 'first', req.payload, known)],
})
