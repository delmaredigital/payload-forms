import { describe, expect, it } from 'vitest'
import { contrast, defaultDesign, evaluateForm, isSafeUrl, readableOn, textContrast, validateDefinition, videoSource, type FormDefinition } from '../../src/core/index.js'

const form = (extra: object = {}, page: object = {}, questions: object[] = []): FormDefinition =>
  ({ pages: [{ id: 'p', ...page, questions: [{ id: 'name', type: 'shortText', label: 'Name' }, ...questions] }], ...extra }) as FormDefinition
const problems = (value: unknown) => validateDefinition(value).map(({ message }) => message)
const image = { url: '/api/media/file/table.jpg', alt: 'A table', focusX: 70, focusY: 40, media: 3 }

describe('design', () => {
  it('accepts a full design, looks and screens', () => {
    expect(problems(form({
      design: { ...defaultDesign, display: 'question', logo: image },
      welcome: { title: 'Hi', message: 'Come in', button: 'Start', layout: 'background', image, shade: 40 },
      confirmation: { title: 'Thanks', button: 'Home', url: '/', layout: 'left', image },
    }, { layout: 'right', image, description: 'About you' }, [
      { id: 'stars', type: 'rating', label: 'How was it?', width: 'half', settings: { max: 5, look: 'stars', lowLabel: 'Poor' } },
      { id: 'pic', type: 'image', label: 'The hall', settings: { image } },
      { id: 'clip', type: 'video', label: 'Tour', settings: { url: 'https://youtu.be/dQw4w9WgXcQ' } },
      { id: 'head', type: 'statement', label: 'Next', settings: { size: 'large', align: 'center' } },
    ]))).toEqual([])
  })

  it.each([
    ['a color that is not hex', { design: { ...defaultDesign, accent: 'red;}' } }],
    ['a font name with CSS in it', { design: { ...defaultDesign, bodyFont: 'a, b' } }],
    ['an unknown design property', { design: { ...defaultDesign, css: 'x' } }],
    ['a logo with a script address', { design: { ...defaultDesign, logo: { url: 'javascript:alert(1)' } } }],
    ['a shade that hides nothing it should', { welcome: { shade: 120 } }],
    ['a layout that does not exist', { welcome: { layout: 'diagonal' } }],
    ['a link with a script address', { confirmation: { url: 'javascript:alert(1)' } }],
    ['a focus point outside the picture', { welcome: { image: { url: '/a.jpg', focusX: 101 } } }],
  ])('refuses %s', (_, extra) => expect(problems(form(extra))).toHaveLength(1))

  it.each([
    ['image', {}], ['image', { image: { url: 'data:image/svg+xml,x' } }], ['video', {}],
    ['video', { url: 'https://evil.example/embed' }], ['rating', { max: 40 }], ['statement', { size: 'huge' }],
  ])('refuses a %s block with settings %j', (type, settings) =>
    expect(problems(form({}, {}, [{ id: 'x', type, label: 'X', settings }]))).toHaveLength(1))

  it('checks ratings and never asks for an answer to a picture', () => {
    const definition = form({}, {}, [{ id: 'stars', type: 'rating', label: 'R', settings: { max: 5 } }, { id: 'pic', type: 'image', label: 'P', required: true, settings: { image } }])
    expect(evaluateForm(definition, { name: 'A', stars: 5, pic: 'x' })).toMatchObject({ answers: { name: 'A', stars: 5 }, errors: {} })
    for (const stars of [0, 6, 2.5, '3']) expect(evaluateForm(definition, { stars }).errors.stars).toEqual({ code: 'notAChoice' })
  })

  it('only trusts web addresses and paths on this site', () => {
    for (const url of ['https://a.example/x', '/x', '/x?y=1#z']) expect(isSafeUrl(url)).toBe(true)
    for (const url of ['//evil.example', '/\\evil.example', 'javascript:x', ' https://a.example', 'data:text/html,x', '', 3]) expect(isSafeUrl(url)).toBe(false)
  })

  it('plays videos only from known places', () => {
    const youtube = { kind: 'frame', src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' }
    for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://youtu.be/dQw4w9WgXcQ', 'https://m.youtube.com/shorts/dQw4w9WgXcQ']) expect(videoSource(url)).toEqual(youtube)
    expect(videoSource('https://vimeo.com/123456789')?.src).toBe('https://player.vimeo.com/video/123456789?dnt=1')
    expect(videoSource('/api/media/file/tour.mp4')?.kind).toBe('file')
    for (const url of ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://youtube.com/watch?v="><script>', 'https://example.com']) expect(videoSource(url)).toBeUndefined()
  })

  it('measures contrast, counting the worst a picture can do', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21)
    expect(readableOn('#ffd259')).toBe('#000000')
    const night = { ...defaultDesign, background: '#1c1030', text: '#ffffff' }
    expect(textContrast(night)).toBeGreaterThan(15)
    expect(textContrast(night, { layout: 'background', image, shade: 0 })).toBeCloseTo(1)
    expect(textContrast(night, { layout: 'background', image, shade: 80 })).toBeGreaterThan(4.5)
  })
})
