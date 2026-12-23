import { useCallback, useRef, useState } from 'react'
import type { FollowUp, FormDefinition, Stage } from '../core/index.js'

/** Everything a person edits in the builder. All of it can be undone. */
export interface Draft {
  title: string
  definition: FormDefinition
  acceptingResponses: boolean
  closesAt?: string | null
  template?: boolean
  /** What happens after someone sends the form. Visitors never see this. */
  followUps?: FollowUp[]
  /** What extensions keep on the form, by name. Visitors never see this. */
  extensions?: Record<string, unknown>
  /** What the team does with a response, step by step. */
  stages?: Stage[]
  /** Days until responses are deleted. */
  keepDays?: number | null
}

interface History { past: Draft[]; present: Draft; future: Draft[]; tag?: string; at: number }
const STEPS = 200

export interface DraftControls {
  draft: Draft
  /** Changes with the same tag in quick succession, such as typing in one field, are undone together. */
  change: (changes: Partial<Draft> | ((draft: Draft) => Partial<Draft>), tag?: string) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
}

export function useDraft(initial: Draft): DraftControls {
  const [history, setHistory] = useState<History>({ past: [], present: initial, future: [], at: 0 })
  const change = useCallback<DraftControls['change']>((changes, tag) => {
    // The clock is read here and not in the updater, which React may run twice.
    const now = Date.now()
    setHistory((history) => {
      const present = { ...history.present, ...(typeof changes === 'function' ? changes(history.present) : changes) }
      if ((Object.keys(present) as (keyof Draft)[]).every((key) => present[key] === history.present[key])) return history
      const together = tag !== undefined && tag === history.tag && now - history.at < 1500
      return { past: together ? history.past : [...history.past, history.present].slice(-STEPS), present, future: [], tag, at: now }
    })
  }, [])
  const undo = useCallback(() => setHistory((history) => {
    const previous = history.past.at(-1)
    return previous ? { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future], at: 0 } : history
  }), [])
  const redo = useCallback(() => setHistory((history) => {
    const [next, ...future] = history.future
    return next ? { past: [...history.past, history.present], present: next, future, at: 0 } : history
  }), [])
  return { draft: history.present, change, undo, redo, canUndo: history.past.length > 0, canRedo: history.future.length > 0 }
}

export type SaveState = 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict'

/** Saves a moment after the last change, one request at a time, and always ends with the newest draft. */
export function useAutosave(save: (draft: Draft) => Promise<'ok' | 'failed' | 'conflict'>, delay = 900) {
  const [state, setState] = useState<SaveState>('saved')
  const pending = useRef<Draft | undefined>(undefined)
  const running = useRef<Promise<boolean> | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const held = useRef<Promise<unknown> | undefined>(undefined)
  const latest = useRef(save)
  latest.current = save

  const drain = useCallback((): Promise<boolean> => {
    // Otherwise the work below would be over before it is remembered as running, and stay remembered.
    if (!running.current && !pending.current) return Promise.resolve(true)
    running.current ??= (async () => {
      try {
        while (pending.current) {
          const draft = pending.current
          pending.current = undefined
          setState('saving')
          const result = await latest.current(draft).catch(() => 'failed' as const)
          if (result !== 'ok') {
            pending.current ??= draft
            setState(result)
            return false
          }
        }
        setState('saved')
        return true
      } finally {
        running.current = undefined
      }
    })()
    return running.current
  }, [])
  /** Saves what is waiting right now. Resolves to false when it could not. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current)
    return held.current ? held.current.then(() => flush()) : drain()
  }, [drain])
  const schedule = useCallback((draft: Draft) => {
    pending.current = draft
    setState((state) => (state === 'conflict' ? state : 'waiting'))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), delay)
  }, [flush, delay])
  /** Saves what is waiting and then does something else, such as publishing. One at a time; changes made meanwhile are saved after it. */
  const exclusive = useCallback(<T,>(task: () => Promise<T>): Promise<T | undefined> => {
    const work = (held.current ?? Promise.resolve()).then(async () => {
      clearTimeout(timer.current)
      return (await drain()) ? task() : undefined
    })
    const over = held.current = work.then(() => {}, () => {}).then(() => { if (held.current === over) held.current = undefined })
    return work.finally(() => over)
  }, [drain])
  return { state, schedule, flush, exclusive, isWaiting: () => pending.current !== undefined || running.current !== undefined || held.current !== undefined }
}
