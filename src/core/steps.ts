import { CALCULATION } from './calculation.js'
import type { Evaluation } from './evaluate.js'
import type { FormDefinition, Page, Question } from './types.js'

/** What a visitor sees at once: a whole page, or one question of it. */
export interface Step {
  page: Page
  questions: Question[]
}

const isContent = ({ type }: Question) => type === 'statement' || type === 'image' || type === 'video' || type === CALCULATION

/** Its collection offers nothing right now, and nobody has to answer it. */
const isIdle = ({ required, settings }: Question) => !required && settings?.choicesFrom !== undefined && Array.isArray(settings.choices) && !settings.choices.length

/**
 * The steps a visitor goes through with their current answers. One question at
 * a time, headings and pictures stay with the question after them, and two
 * half-width questions stay together.
 */
export function getSteps(definition: FormDefinition, seen: Pick<Evaluation, 'pages' | 'questions'>, /** These are shown also when nothing is on offer. */ keep?: ReadonlySet<string>): Step[] {
  return definition.pages.flatMap((page): Step[] => {
    if (!seen.pages.has(page.id)) return []
    const questions = page.questions.filter((question) => seen.questions.has(question.id) && !question.hidden && (keep?.has(question.id) || !isIdle(question)))
    if (!questions.length) return []
    if (definition.design?.display !== 'question') return [{ page, questions }]
    const steps: Question[][] = []
    let open: Question[] = []
    let halfOpen = false
    for (const question of questions) {
      if (halfOpen && question.width === 'half' && !isContent(question)) {
        steps.at(-1)!.push(question)
        halfOpen = false
        continue
      }
      halfOpen = false
      open.push(question)
      if (isContent(question)) continue
      steps.push(open)
      open = []
      halfOpen = question.width === 'half'
    }
    if (open.length) steps.push(open)
    return steps.map((group) => ({ page, questions: group }))
  })
}
