/** An error in our own words, which never quote an answer. */
export class PlainError extends Error {}

const EMAILS = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g

/**
 * What went wrong with a follow-up, without the visitor's answers: mail servers
 * and other services like to quote them. With encryption on, only the kind of
 * error is kept, because an answer could come back in any shape.
 */
export function withoutAnswers(error: unknown, typed: readonly string[], encrypted: boolean): string {
  if (error instanceof PlainError) return error.message
  if (encrypted) {
    const { name, code } = (error instanceof Error ? error : {}) as { name?: string; code?: unknown }
    return [name ?? 'unknown error', typeof code === 'string' || typeof code === 'number' ? `(${String(code).slice(0, 40)})` : ''].join(' ').trim()
  }
  // Longest first, so a short answer can't break up a long one.
  const words = [...new Set(typed)].filter((text) => text.trim().length > 2).sort((a, b) => b.length - a.length)
  return words.reduce((message, text) => message.replaceAll(text, '…'), safeMessage(error)).replace(EMAILS, '…')
}

/** Database errors can quote the whole query, answers included. Log only what the database itself said. */
export function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const { cause } = error
  if (cause instanceof Error) return `${error.name}: ${cause.message}`
  return /failed query|params:/i.test(error.message) ? error.name : `${error.name}: ${error.message}`
}
