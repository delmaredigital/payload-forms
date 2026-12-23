import { isId, isRecord, isStorable } from './util.js'

/** A step between "new" and "done" that the team moves responses through, such as an interview. */
export interface Stage {
  id: string
  name: string
  /** Nothing is left to do then, such as "Hired". */
  done?: boolean
}
export const MAX_STAGES = 20

/** What is wrong with the stages of a form, if anything. */
export function checkStages(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) return 'The stages are not valid.'
  if (value.length > MAX_STAGES) return `A form can have up to ${MAX_STAGES} stages.`
  const seen = new Set<string>()
  for (const stage of value) {
    if (!isRecord(stage) || !isId(stage.id) || seen.has(stage.id) || Object.keys(stage).some((key) => !['id', 'name', 'done'].includes(key)) || (stage.done !== undefined && typeof stage.done !== 'boolean')) return 'The stages are not valid.'
    if (typeof stage.name !== 'string' || !stage.name.trim()) return 'Every stage needs a name.'
    if (stage.name.length > 60 || !isStorable(stage.name)) return 'The name of a stage can have up to 60 characters.'
    seen.add(stage.id)
  }
}
export const readStages = (value: unknown): Stage[] => (Array.isArray(value) && !checkStages(value) ? value as Stage[] : [])

const STATUS: Record<string, string> = { new: 'New', open: 'In progress', done: 'Done' }
/** Where a response is, in words. A stage can be gone from the form by now. */
export const sayStage = (stages: readonly Stage[], { status, stage }: { status?: string | null; stage?: string | null }): string =>
  stages.find(({ id }) => id === stage)?.name ?? STATUS[status ?? 'new'] ?? 'New'
