'use client'

import { useEffect, useRef, useState } from 'react'
import { checkFile, errorMessage, fileEndings, isRecord, isUploading, type AnswerError, type FileAnswer, type FileSettings, type Question } from '../core/index.js'
import { localeTag } from '../core/util.js'
import type { FieldProps } from './fields.js'

export type UploadFile = (file: File, question: Question) => Promise<{ file: string } | { error: AnswerError }>
type Entry = FileAnswer | { pending: string; name: string; size: number }

/** Uploads that are really running. Others were cut off by a reload. */
const running = new Set<string>()
const entriesOf = (value: unknown): Entry[] => (Array.isArray(value) ? value.filter((entry) => isRecord(entry) && typeof entry.name === 'string') as Entry[] : [])
const keyOf = (entry: Entry) => ('pending' in entry ? entry.pending : String(entry.id))
const sizeText = (bytes: number, locale?: string) => {
  const [size, unit] = bytes < 1e6 ? [Math.max(bytes / 1e3, 1), 'kilobyte'] : [bytes / 1e6, 'megabyte']
  return new Intl.NumberFormat(localeTag(locale), { style: 'unit', unit, maximumFractionDigits: size < 10 && unit === 'megabyte' ? 1 : 0 }).format(size).replace(' ', '\u00a0')
}

/** Files are sent as soon as they are chosen, so sending the form stays quick. */
export function FileField({ question, value, onChange, controlProps, context }: FieldProps) {
  const { texts, upload, maxFileBytes } = context
  const settings = (question.settings ?? {}) as FileSettings
  const max = settings.maxFiles ?? 1
  const entries = entriesOf(value)
  const input = useRef<HTMLInputElement>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [over, setOver] = useState(false)
  // Each change starts from the newest list: several uploads can end while others run.
  const change = (next: (entries: Entry[]) => Entry[]) => onChange((current: unknown) => { const list = next(entriesOf(current)); return list.length ? list : undefined })

  // Also after the first render: the form puts back what a reload interrupted a moment later.
  const cutOff = entries.some((entry) => 'pending' in entry && !running.has(entry.pending))
  useEffect(() => { if (cutOff) change((list) => list.filter((entry) => !('pending' in entry) || running.has(entry.pending))) }, [cutOff])

  const add = (files: File[]) => {
    const say = (name: string, error: AnswerError) => setProblems((all) => [...all, `${name}: ${errorMessage(error, context.messages, context.locale)}`])
    setProblems([])
    // One file at most: choosing another one replaces it.
    const room = max === 1 ? 1 : max - entries.length
    if (files.length > room) setProblems([errorMessage({ code: 'tooManyFiles', limit: max }, context.messages, context.locale)])
    for (const file of files.slice(0, Math.max(room, 0))) {
      const problem = checkFile(file, settings, maxFileBytes)
      if (problem) { say(file.name, problem); continue }
      const pending = Math.random().toString(36).slice(2)
      running.add(pending)
      change((list) => [...(max === 1 ? [] : list), { pending, name: file.name, size: file.size }])
      void (upload ? upload(file, question) : Promise.resolve({ error: { code: 'fileFailed' } })).catch(() => ({ error: { code: 'fileFailed' } })).then((result) => {
        running.delete(pending)
        change((list) => list.flatMap((entry): Entry[] => (!('pending' in entry) || entry.pending !== pending ? [entry] : 'file' in result ? [{ id: result.file, name: file.name, size: file.size, type: file.type }] : [])))
        if ('error' in result) say(file.name, result.error)
      })
    }
  }
  return (
    <div className="pf__files">
      {(max === 1 ? !entries.length : entries.length < max) && (
        <label
          className="pf__drop" data-over={over}
          onDragOver={(event) => { event.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
          onDrop={(event) => { event.preventDefault(); setOver(false); add([...event.dataTransfer.files]) }}
        >
          <input
            {...controlProps} ref={input} type="file" multiple={max > 1} accept={fileEndings(settings).map((ending) => `.${ending}`).join(',')}
            onChange={(event) => { add([...(event.target.files ?? [])]); event.target.value = '' }}
          />
          <span className="pf__drop-text">{texts(max > 1 ? 'chooseFiles' : 'chooseFile')}</span>
          <span className="pf__help">{[fileEndings(settings).filter((ending) => ending !== 'jpeg').map((ending) => ending.toUpperCase()).join(', '), maxFileBytes && texts('fileLimit', { size: sizeText(maxFileBytes, context.locale) })].filter(Boolean).join(' · ')}</span>
        </label>
      )}
      {entries.length > 0 && (
        <ul className="pf__file-list">
          {entries.map((entry) => (
            <li key={keyOf(entry)}>
              <span className="pf__file-name">{entry.name}</span>
              <span className="pf__help">{isUploading(entry) ? texts('fileSending') : sizeText(entry.size, context.locale)}</span>
              <button type="button" aria-label={texts('fileRemove', { name: entry.name })} onClick={() => { if ('pending' in entry) running.delete(entry.pending); change((list) => list.filter((other) => keyOf(other) !== keyOf(entry))); requestAnimationFrame(() => input.current?.focus()) }}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div role="status" className="pf__sr">{entries.length ? entries.map((entry) => `${entry.name}: ${isUploading(entry) ? texts('fileSending') : texts('fileReady')}`).join('. ') : ''}</div>
      {problems.map((problem) => <p key={problem} className="pf__error" role="alert">{problem}</p>)}
    </div>
  )
}
