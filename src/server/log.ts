/** Database errors can quote the whole query, answers included. Log only what the database itself said. */
export function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const { cause } = error
  if (cause instanceof Error) return `${error.name}: ${cause.message}`
  return /failed query|params:/i.test(error.message) ? error.name : `${error.name}: ${error.message}`
}
