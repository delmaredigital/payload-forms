import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  contrast, CORNERS, DEFAULT_SHADE, defaultDesign, evaluateForm, getSteps, isColor, LAYOUTS, readableOn, resolveText, textContrast,
  type FormDesign, type Layout, type PageLook,
} from '../core/index.js'
import { DoneAction, Frame, Screen, StepView } from '../react/stage.js'
import type { Theme } from '../templates/index.js'
import { useEditor } from './editor.js'
import { ImagePicker } from './ImagePicker.js'
import { plain } from './meta.js'
import * as ops from './ops.js'
import { mark, useT, type Translate } from './translate.js'
import { Row, Segments, SelectRow } from './ui.js'

const LAYOUT_NAMES: Record<Layout, string> = { plain: mark('Plain'), top: mark('Top'), left: mark('Left'), right: mark('Right'), background: mark('Behind') }
const LAYOUT_SHAPES: Record<Layout, string> = { plain: '', top: 'M1 1h38v10H1z', left: 'M1 1h16v26H1z', right: 'M23 1h16v26H23z', background: 'M1 1h38v26H1z' }
const CORNER_NAMES = { square: mark('Square'), soft: mark('Soft'), round: mark('Round') }

/** Every page that has a look of its own, the two extra ones included. */
function usePages() {
  const t = useT()
  const { definition, words } = useEditor()
  return [
    ...(definition.welcome ? [{ id: 'welcome', name: t('Welcome') }] : []),
    ...definition.pages.map((page, index) => ({ id: page.id, name: plain(page.title, words.locale, words.fallback) || t('Page {number}', { number: index + 1 }) })),
    { id: 'confirmation', name: t('Thank you') },
  ]
}
export function lookOf(definition: ReturnType<typeof useEditor>['definition'], id: string): PageLook {
  return (id === 'welcome' || id === 'confirmation' ? definition[id] : ops.findPage(definition, id)) ?? {}
}

export function Themes({ themes }: { themes: readonly Theme[] }) {
  const t = useT()
  const { definition, fonts, edit } = useEditor()
  const design = definition.design ?? defaultDesign
  const parts = ['background', 'text', 'accent', 'headingFont', 'bodyFont', 'corners'] as const
  return (
    <>
      <h2>{t('Themes')}</h2>
      <div className="pfb-themes">
        {themes.map((theme) => (
          <button
            key={theme.id} type="button" className="pfb-theme" aria-pressed={parts.every((part) => (design[part] ?? defaultDesign[part]) === (theme.design[part] ?? defaultDesign[part]))}
            // How the form is shown and its logo belong to the form, not to the theme.
            onClick={() => edit((form) => ({ ...form, design: ops.patch({ ...theme.design } as FormDesign, { display: form.design?.display, logo: form.design?.logo }) }))}
          >
            <span className="pfb-theme__swatch" style={{ background: theme.design.background, color: theme.design.text, fontFamily: fonts[theme.design.headingFont ?? 'inherit']?.stack }}>
              <span aria-hidden="true">Aa</span><span style={{ background: theme.design.accent, borderRadius: { square: 0, soft: 3, round: 9 }[theme.design.corners ?? 'soft'] }} />
            </span>
            <span className="pfb-theme__name">{theme.name}</span>
          </button>
        ))}
      </div>
    </>
  )
}

export const devices = (t: Translate) => [{ value: 'desktop', label: t('Desktop') }, { value: 'phone', label: t('Phone') }]

/** Shows a form as wide as on a real desktop, made smaller to fit, or in a phone's width. */
export function Device({ device, children }: { device: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = box.current!
    const fit = () => element.style.setProperty('--pfb-zoom', String(Math.min(1, element.clientWidth / 1200)))
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return <div ref={box} className={`pfb-screen pfb-screen--${device}`}><div>{children}</div></div>
}

export function DesignStage({ page, onPage }: { page: string; onPage: (id: string) => void }) {
  const t = useT()
  const { words, context, fonts, types, offered } = useEditor()
  // With what the collections offer.
  const { definition } = words
  const [device, setDevice] = useState('desktop')
  const pages = usePages()
  const stacks = Object.fromEntries(Object.entries(fonts).map(([name, { stack }]) => [name, stack]))
  const single = definition.design?.display === 'question'
  const current = ops.findPage(definition, page)
  // The page as it opens, before anything is answered. Rules are for Test.
  const step = useMemo(() => {
    if (!current) return
    const seen = evaluateForm(definition, {}, types)
    const questions = new Set(current.questions.filter(({ id, showWhen }) => seen.questions.has(id) || !showWhen).map(({ id }) => id))
    return getSteps(definition, { pages: new Set([current.id]), questions })[0]
  }, [definition, current, types])
  const texts = context.texts
  const read = (text: typeof definition.submitLabel, fallback: string) => resolveText(text, context.locale, context.fallbackLocale) || fallback
  const at = definition.pages.indexOf(current!)
  return (
    <>
      <div className="pfb-stage__tools">
        <nav className="pfb-tabs" aria-label={t('Pages')}>{pages.map(({ id, name }) => <button key={id} type="button" aria-current={id === page || undefined} onClick={() => onPage(id)}>{name}</button>)}</nav>
        <Segments label={t('Screen size')} value={device} options={devices(t)} onChange={setDevice} />
      </div>
      <Device device={device}>
        <div inert>
          <Frame design={definition.design} look={lookOf(definition, page)} context={context} fonts={stacks} progress={current && { step: at + 1, total: Math.max(definition.pages.length, 2) }}>
            {page === 'welcome' && <Screen screen={definition.welcome ?? {}} context={context} action={<span className="pf__button">{read(definition.welcome?.button, texts('start'))}</span>} />}
            {page === 'confirmation' && <Screen screen={definition.confirmation ?? {}} title={texts('thanksTitle')} message={definition.confirmation?.title ? undefined : texts('thanksMessage')} context={context} action={<DoneAction screen={definition.confirmation ?? {}} context={context} />} />}
            {step && (
              <>
                <StepView step={{ ...step, questions: ops.withPlaceholders(step.questions, offered) }} display={definition.design?.display} values={{}} errors={{}} onAnswer={() => {}} context={context} />
                <div className="pf__actions"><span className="pf__button">{at === definition.pages.length - 1 && !single ? read(definition.submitLabel, texts('submit')) : texts('next')}</span></div>
              </>
            )}
            {current && !step && <p className="pf__help">{t('This page is empty.')}</p>}
          </Frame>
        </div>
      </Device>
    </>
  )
}

function Color({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <div className="pfb-color"><Row label={label}>{(id) => <input id={id} type="color" value={isColor(value) ? value : '#000000'} onChange={(event) => onChange(event.target.value)} />}</Row></div>
}

export function DesignPanel({ page }: { page: string }) {
  const t = useT()
  const { definition, fonts, edit } = useEditor()
  const design = definition.design ?? defaultDesign
  const look = lookOf(definition, page)
  const setDesign = (changes: Partial<FormDesign>) => edit((form) => ({ ...form, design: ops.patch(form.design ?? defaultDesign, changes) }), `design:${Object.keys(changes)[0]}`)
  const change = (form: typeof definition, id: string, changes: PageLook) =>
    (id === 'welcome' || id === 'confirmation' ? { ...form, [id]: ops.patch(form[id] ?? {}, changes) } : ops.updatePage(form, id, changes))
  const setLook = (changes: PageLook) => edit((form) => change(form, page, changes), `look:${page}:${Object.keys(changes)[0]}`)
  const layout = look.image ? look.layout ?? 'plain' : look.layout ?? 'plain'
  const ratio = textContrast(design, look)
  const shown = ratio.toLocaleString(t.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const button = contrast(readableOn(design.accent), design.accent)
  const fontOptions = Object.entries(fonts).map(([value, { label }]) => ({ value, label }))
  const toAll = () => edit((form) => [...(form.welcome ? ['welcome'] : []), ...form.pages.map(({ id }) => id), 'confirmation'].reduce((next, id) => change(next, id, { layout: look.layout, image: look.image, shade: look.shade }), form))
  return (
    <div className="pfb-stack">
      <h2>{t('This page')}</h2>
      <div role="group" aria-label={t('Where the picture goes')}>
        <div className="pfb-label" aria-hidden="true">{t('Where the picture goes')}</div>
        <div className="pfb-layouts">
          {LAYOUTS.map((name) => (
            <button key={name} type="button" aria-pressed={layout === name} onClick={() => setLook({ layout: name })}>
              <svg aria-hidden="true" viewBox="0 0 40 28" fill="none" stroke="currentColor"><rect x=".5" y=".5" width="39" height="27" rx="2" />{LAYOUT_SHAPES[name] && <path d={LAYOUT_SHAPES[name]} fill="currentColor" stroke="none" opacity=".35" />}</svg>
              {t(LAYOUT_NAMES[name])}
            </button>
          ))}
        </div>
      </div>
      {layout !== 'plain' && <ImagePicker key={page} label={t('Picture')} image={look.image} onChange={(image) => setLook({ image })} alt />}
      {layout === 'background' && look.image && (
        <Row label={t('How much of the background color covers it')}>{(id) => <input id={id} type="range" min={0} max={90} step={2} value={look.shade ?? DEFAULT_SHADE} onChange={(event) => setLook({ shade: event.target.valueAsNumber })} />}</Row>
      )}
      {/* Always there: screen readers only say what changes in it. */}
      <div role="status" className="pfb-live">{ratio < 4.5 && <p className="pfb-contrast pfb-contrast--bad">{`${t('Text can be hard to read here (contrast {contrast}, aim for 4.5).', { contrast: shown })} ${layout === 'background' ? t('Cover more of the picture, or change the text color.') : t('Change the text or background color.')}`}</p>}</div>
      {look.image && layout !== 'plain' && <button type="button" className="pfb-link" onClick={toAll}>{t('Use this picture and layout on every page')}</button>}
      <hr />
      <h2>{t('Whole form')}</h2>
      <div>
        <Segments wide label={t('How visitors go through it')} value={design.display ?? 'page'} options={[{ value: 'page', label: t('Page by page') }, { value: 'question', label: t('One at a time') }]} onChange={(display) => setDesign({ display: display as FormDesign['display'] })} />
      </div>
      <div className="pfb-colors">
        <Color label={t('Background')} value={design.background} onChange={(background) => setDesign({ background })} />
        <Color label={t('Text')} value={design.text} onChange={(text) => setDesign({ text })} />
        <Color label={t('Buttons')} value={design.accent} onChange={(accent) => setDesign({ accent })} />
      </div>
      {button < 4.5 && <p className="pfb-problem">{t('The text on buttons can be hard to read. Pick a lighter or darker color.')}</p>}
      <div className="pfb-pair">
        <SelectRow label={t('Headings')} value={design.headingFont ?? 'inherit'} options={fontOptions} onChange={(headingFont) => setDesign({ headingFont })} />
        <SelectRow label={t('Text')} value={design.bodyFont ?? 'inherit'} options={fontOptions} onChange={(bodyFont) => setDesign({ bodyFont })} />
      </div>
      <div>
        <div className="pfb-label" aria-hidden="true">{t('Corners')}</div>
        <Segments wide label={t('Corners')} value={design.corners ?? 'soft'} options={CORNERS.map((value) => ({ value, label: t(CORNER_NAMES[value]) }))} onChange={(corners) => setDesign({ corners: corners as FormDesign['corners'] })} />
      </div>
      <ImagePicker label={t('Logo')} image={design.logo} focus={false} alt onChange={(logo) => setDesign({ logo })} />
    </div>
  )
}
