import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { icons, type IconName } from './icons.js'
import { useT } from './translate.js'

/** Whether everything is one long page, as on a phone, instead of columns that scroll by themselves. */
export const isNarrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 960px)').matches

export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg aria-hidden="true" className="pfb-icon" width={size} height={size} viewBox="0 0 16 16"><path d={icons[name]} /></svg>
)

export function IconButton({ icon, label, onClick, disabled, className = '' }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; className?: string }) {
  return <button type="button" className={`pfb-iconbutton ${className}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}><Icon name={icon} /></button>
}

/** The shape of a list that isn't there yet. */
export const Waiting = ({ rows = 8 }: { rows?: number }) => <div className="pfb-waiting" aria-hidden="true">{Array.from({ length: rows }, (_, index) => <span key={index} />)}</div>

export function Row({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="pfb-row">
      <label className="pfb-label" htmlFor={id}>{label}</label>
      {children(id, hint || error ? `${id}-hint` : undefined)}
      {(error || hint) && <p id={`${id}-hint`} className={error ? 'pfb-problem' : 'pfb-hint'}>{error || hint}</p>}
    </div>
  )
}

interface TextProps {
  label: string
  value: string
  onChange: (value: string) => void
  hint?: ReactNode
  error?: string
  placeholder?: string
  lines?: number
  inputRef?: Ref<HTMLInputElement | HTMLTextAreaElement>
  dir?: string
}
export function TextRow({ label, value, onChange, hint, error, placeholder, lines, inputRef, dir }: TextProps) {
  return (
    <Row label={label} hint={hint} error={error}>
      {(id, describedBy) => {
        const shared = { id, dir, className: 'pfb-input', value, placeholder, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined }
        return lines
          ? <textarea {...shared} ref={inputRef as Ref<HTMLTextAreaElement>} rows={lines} onChange={(event) => onChange(event.target.value)} />
          : <input {...shared} ref={inputRef as Ref<HTMLInputElement>} type="text" onChange={(event) => onChange(event.target.value)} />
      }}
    </Row>
  )
}

/** Empty means "no limit". Nothing is passed on while the number isn't finished. */
export function NumberRow({ label, value, onChange, hint, ...rest }: { label: string; value: number | undefined; onChange: (value: number | undefined) => void; hint?: string } & Pick<InputHTMLAttributes<HTMLInputElement>, 'min' | 'max' | 'step' | 'placeholder'>) {
  return (
    <Row label={label} hint={hint}>
      {(id, describedBy) => <input {...rest} id={id} aria-describedby={describedBy} className="pfb-input" type="number" value={value ?? ''} onChange={(event) => { if (event.target.value === '') onChange(undefined); else if (Number.isFinite(event.target.valueAsNumber)) onChange(event.target.valueAsNumber) }} />}
    </Row>
  )
}

export interface Option { value: string; label: string }
export function SelectRow({ label, value, options, onChange, hint }: { label: string; value: string; options: readonly Option[]; onChange: (value: string) => void; hint?: string }) {
  return <Row label={label} hint={hint}>{(id, describedBy) => <Select id={id} aria-describedby={describedBy} value={value} options={options} onChange={onChange} />}</Row>
}
export function Select({ value, options, onChange, ...rest }: { value: string; options: readonly Option[]; onChange: (value: string) => void; id?: string; 'aria-label'?: string; 'aria-describedby'?: string }) {
  return (
    <select {...rest} className="pfb-input pfb-select" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  )
}

export function Check({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (checked: boolean) => void; hint?: string }) {
  const id = useId()
  return (
    <div>
      <label className="pfb-check"><input type="checkbox" checked={checked} aria-describedby={hint ? id : undefined} onChange={(event) => onChange(event.target.checked)} />{label}</label>
      {hint && <p id={id} className="pfb-hint pfb-hint--indent">{hint}</p>}
    </div>
  )
}

/** A few options side by side, one of them on. */
export function Segments({ label, value, options, onChange, wide }: { label: string; value: string; options: readonly Option[]; onChange: (value: string) => void; wide?: boolean }) {
  return (
    <div role="group" aria-label={label} className={`pfb-segments${wide ? ' pfb-segments--wide' : ''}`}>
      {options.map((option) => <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  )
}

/** A button that opens a short list of actions. Arrow keys move through it, Escape closes it. */
export function Menu({ label, icon, items }: { label: string; icon: IconName; items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return
    const all = [...root.current!.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape' || event.key === 'Tab') {
      setOpen(false)
      if (event.key === 'Escape') root.current!.querySelector('button')!.focus()
    } else if (event.key === 'ArrowDown') all[(at + 1) % all.length]!.focus()
    else if (event.key === 'ArrowUp') all[(at - 1 + all.length) % all.length]!.focus()
    else return
    if (event.key !== 'Tab') event.preventDefault()
  }
  return (
    <div className="pfb-menu" ref={root} onKeyDown={onKeyDown}>
      <button type="button" className="pfb-iconbutton pfb-iconbutton--line" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={icon} /></button>
      {open && (
        <div role="menu" className="pfb-menu__list">
          {items.map((item) => <button key={item.label} type="button" role="menuitem" tabIndex={-1} className={item.danger ? 'pfb-danger' : undefined} onClick={() => { setOpen(false); item.onClick() }}>{item.label}</button>)}
        </div>
      )}
    </div>
  )
}

/** Asks before something that can't be undone. */
export function Confirm({ title, children, action, onConfirm, onClose }: { title: string; children: ReactNode; action: string; onConfirm: () => void; onClose: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal?.() }, [])
  return (
    <dialog ref={ref} className="pfb-dialog" aria-labelledby={id} onClose={onClose}>
      <h2 id={id}>{title}</h2>
      <p>{children}</p>
      <div className="pfb-dialog__actions">
        <button type="button" className="pfb-button" onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className="pfb-button pfb-button--main" onClick={() => { onClose(); onConfirm() }}>{action}</button>
      </div>
    </dialog>
  )
}
