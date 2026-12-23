import type { CSSProperties, ReactNode, Ref } from 'react'
import { DEFAULT_SHADE, defaultDesign, resolveText, type Answers, type AnswerError, type Confirmation, type FormDesign, type FormScreen, type PageLook, type Question, type Step } from '../core/index.js'
import { localeTag } from '../core/util.js'
import { Field, Picture, resolveUrl, type FormContext } from './fields.js'
import { Prose } from './inline.js'
import { lookVariables } from './look.js'
import { formStyles } from './styles.js'

export interface FrameProps {
  design?: FormDesign
  look?: PageLook
  context: FormContext
  fonts?: Record<string, string>
  /** Fills the window, for a page that is only this form. */
  fullPage?: boolean
  /** From 0 to 1. Leave it out to show no progress. */
  progress?: { step: number; total: number }
  motion?: boolean
  styles?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
}

/** The background, picture, logo and progress around whatever the form is showing. */
export function Frame({ design = defaultDesign, look = {}, context, fonts, fullPage, progress, motion, styles = true, className, style, children }: FrameProps) {
  const layout = look.image ? look.layout ?? 'plain' : 'plain'
  return (
    <>
      {styles && <style href="payload-forms" precedence="medium">{formStyles}</style>}
      <div
        className={['pf', fullPage && 'pf--full', className].filter(Boolean).join(' ')} data-display={design.display ?? 'page'} data-motion={motion} lang={localeTag(context.locale)}
        style={{ ...lookVariables(design, fonts), '--pf-shade': (look.shade ?? DEFAULT_SHADE) / 100, ...style } as CSSProperties}
      >
        <div className="pf__view" data-layout={layout}>
          {look.image && layout !== 'plain' && <div className="pf__picture"><Picture image={look.image} context={context} /></div>}
          <div className="pf__main">
            <div className="pf__column">
              {design.logo && <Picture className="pf__logo" image={design.logo} context={context} />}
              {progress && progress.total > 1 && (
                <div className="pf__progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.step} aria-valuetext={context.texts('progress', progress)} aria-label={context.texts('progress', progress)}>
                  <span style={{ width: `${(progress.step / progress.total) * 100}%` }} />
                </div>
              )}
              {children}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

/** The welcome page, the thank-you page and the note on a closed form. */
export function Screen({ screen, title, message, context, action, focusRef }: {
  screen: FormScreen; title?: string; message?: string; context: FormContext; action?: ReactNode; focusRef?: Ref<HTMLDivElement>
}) {
  const read = (text: FormScreen['title'], fallback = '') => resolveText(text, context.locale, context.fallbackLocale) || fallback
  const heading = read(screen.title, title)
  return (
    <div className="pf__step pf__screen" ref={focusRef} tabIndex={-1}>
      {heading && <h2 className="pf__title pf__title--hero">{heading}</h2>}
      <Prose className="pf__prose" text={read(screen.message, message)} />
      {action && <div className="pf__actions">{action}</div>}
    </div>
  )
}

export function DoneAction({ screen, context }: { screen: Confirmation; context: FormContext }) {
  const text = resolveText(screen.button, context.locale, context.fallbackLocale)
  return screen.url && text ? <a className="pf__button" href={resolveUrl(screen.url)}>{text}</a> : null
}

export interface StepViewProps {
  step: Step
  /** Whether this is the first step of its page, which is where the page's text goes. */
  opensPage?: boolean
  display?: FormDesign['display']
  values: Answers
  errors: Record<string, AnswerError>
  onAnswer: (id: string, value: unknown) => void
  context: FormContext
  /** Lets the builder put its own controls around a question. */
  wrap?: (question: Question, field: ReactNode) => ReactNode
}

export function StepView({ step, opensPage = true, display = 'page', values, errors, onAnswer, context, wrap = (_, field) => field }: StepViewProps) {
  const title = resolveText(step.page.title, context.locale, context.fallbackLocale)
  const single = display === 'question'
  return (
    <>
      {title && <h2 className={`pf__title${single ? ' pf__title--kicker' : ''}`}>{title}</h2>}
      {opensPage && <Prose className="pf__prose" text={resolveText(step.page.description, context.locale, context.fallbackLocale)} />}
      <div className="pf__items">
        {step.questions.map((question) => wrap(question, (
          <Field key={question.id} question={question} value={values[question.id]} error={errors[question.id]} onChange={(value) => onAnswer(question.id, value)} context={context} />
        )))}
      </div>
    </>
  )
}
