import { describe, expect, it } from 'vitest'
import { contrast, evaluateForm, getSteps, readableOn, textContrast, validateDefinition, type FormDefinition } from '../../src/core/index.js'
import { art } from '../../src/server/art.js'
import { templates, themes } from '../../src/templates/index.js'

describe('templates', () => {
  it.each(templates.map((template) => [template.id, template.definition] as const))('%s can be published as it is, and every text is readable', (_, definition) => {
    expect(validateDefinition(definition)).toEqual([])
    for (const look of [{}, definition.welcome, definition.confirmation, ...definition.pages]) {
      if (look) expect(textContrast(definition.design!, look)).toBeGreaterThanOrEqual(4.5)
    }
    for (const [, name] of JSON.stringify(definition).matchAll(/art\/(\w+)\.svg/g)) expect(art).toHaveProperty(name!)
  })
  it.each(themes.map((theme) => [theme.name, theme.design] as const))('%s has readable text and buttons', (_, design) => {
    expect(contrast(design.text, design.background)).toBeGreaterThanOrEqual(7)
    expect(contrast(readableOn(design.accent), design.accent)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('steps', () => {
  const q = (id: string, type = 'shortText', width?: 'half') => ({ id, type, label: id, ...(width && { width }), ...(type === 'image' && { settings: { image: { url: '/a.png' } } }) })
  const form = (display: 'page' | 'question'): FormDefinition => ({
    design: { display, background: '#ffffff', text: '#000000', accent: '#000000' },
    pages: [
      { id: 'one', questions: [q('intro', 'statement'), q('first', 'shortText', 'half'), q('last', 'shortText', 'half'), q('third', 'shortText', 'half'), q('mail'), q('pic', 'image')] },
      { id: 'hidden', questions: [{ ...q('extra'), showWhen: { match: 'all', conditions: [{ question: 'mail', operator: 'answered' }] } }] },
    ],
  })
  const ids = (definition: FormDefinition, answers = {}) => getSteps(definition, evaluateForm(definition, answers)).map(({ questions }) => questions.map(({ id }) => id).join('+'))

  it('shows a page at a time and skips a page with nothing on it', () => {
    expect(ids(form('page'))).toEqual(['intro+first+last+third+mail+pic'])
    expect(ids(form('page'), { mail: 'x' })).toEqual(['intro+first+last+third+mail+pic', 'extra'])
  })
  it('one at a time, keeps headings with their question and half-width pairs together', () => {
    expect(ids(form('question'))).toEqual(['intro+first+last', 'third', 'mail', 'pic'])
  })
})
