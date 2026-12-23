import { useState, type MouseEvent } from 'react'
import { isSafeUrl, type FormImage } from '../core/index.js'
import { resolveUrl } from '../react/fields.js'
import { useEditor } from './editor.js'
import * as ops from './ops.js'
import { useT } from './translate.js'
import { Row, TextRow } from './ui.js'

/** Picks a picture and the part of it that always stays in view. */
export function ImagePicker({ label, image, onChange, focus = true, alt }: {
  label: string; image: FormImage | undefined; onChange: (image: FormImage | undefined) => void
  /** Whether the picture gets cropped, so that its focus matters. */
  focus?: boolean
  /** Asks for a description. Leave it out where the picture is only decoration. */
  alt?: boolean
}) {
  const t = useT()
  const { context, openLibrary, art, read, write } = useEditor()
  const [more, setMore] = useState(false)
  const [address, setAddress] = useState('')
  const place = (event: MouseEvent<HTMLButtonElement>) => {
    // Pressing it with the keyboard has no position. The sliders below do the same job.
    if (!image || !event.detail) return
    const box = event.currentTarget.querySelector('img')!.getBoundingClientRect()
    const at = (position: number, start: number, size: number) => Math.round(Math.min(100, Math.max(0, ((position - start) / size) * 100)))
    onChange({ ...image, focusX: at(event.clientX, box.left, box.width), focusY: at(event.clientY, box.top, box.height) })
  }
  const { focusX = 50, focusY = 50 } = image ?? {}
  return (
    <div role="group" aria-label={label}>
      <div className="pfb-label" aria-hidden="true">{label}</div>
      {image && (
        <>
          <button type="button" className="pfb-picture" onClick={place} disabled={!focus} style={{ opacity: 1 }} aria-label={t('Click the part that should always stay in view')}>
            <img src={resolveUrl(image.url, context.origin)} alt="" style={{ objectFit: 'fill', maxHeight: 'none' }} />
            {focus && <span className="pfb-focus" style={{ left: `${focusX}%`, top: `${focusY}%` }} />}
          </button>
          {focus && (
            <>
              <p className="pfb-hint">{t('Click the part that should always stay in view.')}</p>
              <div className="pfb-pair" style={{ marginTop: 10 }}>
                {([['focusX', t('Left to right'), focusX], ['focusY', t('Top to bottom'), focusY]] as const).map(([key, name, value]) => (
                  <Row key={key} label={name}>{(id) => <input id={id} type="range" min={0} max={100} value={value} onChange={(event) => onChange({ ...image, [key]: event.target.valueAsNumber })} />}</Row>
                ))}
              </div>
            </>
          )}
          {alt && <TextRow label={t('Describe it for people who can’t see it')} value={read(image.alt).value} placeholder={read(image.alt).hint || t('Optional')} onChange={(value) => onChange(ops.patch(image, { alt: write(image.alt, value) || undefined }))} />}
        </>
      )}
      <div className="pfb-buttons">
        {openLibrary && <button type="button" className="pfb-button" onClick={() => openLibrary((next) => { onChange(next); setMore(false) })}>{image ? t('Replace') : t('Choose from media')}</button>}
        <button type="button" className="pfb-button" aria-expanded={more} onClick={() => setMore(!more)}>{image && !openLibrary ? t('Replace') : t('More pictures')}</button>
        {image && <button type="button" className="pfb-button" onClick={() => onChange(undefined)}>{t('Remove')}</button>}
      </div>
      {more && (
        <div style={{ marginTop: 12 }}>
          <div className="pfb-gallery">{art.map(({ name, url }) => <button key={name} type="button" aria-label={name} title={name} onClick={() => { onChange({ url }); setMore(false) }}><img src={resolveUrl(url, context.origin)} alt="" /></button>)}</div>
          <div style={{ marginTop: 12 }}>
            <TextRow label={t('Or use a web address')} value={address} placeholder="https://example.com/picture.jpg" onChange={setAddress} error={address && !isSafeUrl(address) ? t('Start with https:// or /.') : undefined} />
            <button type="button" className="pfb-button" style={{ marginTop: 8 }} disabled={!isSafeUrl(address)} onClick={() => { onChange({ url: address }); setAddress(''); setMore(false) }}>{t('Use it')}</button>
          </div>
        </div>
      )}
    </div>
  )
}
