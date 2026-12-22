export interface RateLimitStore {
  /** Counts one attempt and returns how many there were in the current window. */
  hit(key: string, windowMs: number): number | Promise<number>
}

/** Counts in memory. Each server process has its own count, so the real limit grows with the number of processes. */
export function createMemoryStore(maxKeys = 10_000): RateLimitStore {
  const entries = new Map<string, { count: number; resetAt: number }>()
  return {
    hit(key, windowMs) {
      const now = Date.now()
      const entry = entries.get(key)
      if (entry && entry.resetAt > now) return ++entry.count
      entries.delete(key)
      if (entries.size >= maxKeys) {
        for (const [name, { resetAt }] of entries) if (resetAt <= now) entries.delete(name)
        // Still full: forget the oldest, so memory stays bounded.
        if (entries.size >= maxKeys) entries.delete(entries.keys().next().value!)
      }
      entries.set(key, { count: 1, resetAt: now + windowMs })
      return 1
    },
  }
}
