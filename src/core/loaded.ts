/**
 * How the server hands a form to the block that shows it, by way of the page's data. Everyone who may save a page can
 * store anything there, also a form that never existed. So the server seals what it adds, with a key that only its own
 * process knows, and the block shows nothing else. In a browser there is nothing to check a seal with, and no need:
 * the block loads the form from the API there.
 */
export interface LoadedForm { form: unknown; seal: string }
const CHECK = Symbol.for('@delmaredigital/payload-forms/loaded')
/** On globalThis, because Next.js can load the server's part and the block's as separate copies. */
export const sealing = globalThis as { [CHECK]?: (loaded: unknown) => unknown }
export const setSealCheck = (check: (loaded: unknown) => unknown) => { sealing[CHECK] ??= check }
/** The form, if this server added it. */
export const openSealed = (loaded: unknown): unknown => (loaded === undefined || loaded === null ? undefined : sealing[CHECK]?.(loaded))
