import type { LocalizedText } from './types.js'
import { isRecord, isStorable } from './util.js'

/** A picture. `url` is what visitors load. `media` remembers which upload it came from. */
export interface FormImage {
  url: string
  alt?: LocalizedText
  /** The point that stays in view when the picture is cropped, in percent. Default: 50, 50. */
  focusX?: number
  focusY?: number
  media?: string | number
}

export const LAYOUTS = ['plain', 'top', 'left', 'right', 'background'] as const
export type Layout = (typeof LAYOUTS)[number]

/** How one page looks. Without an image, every layout is `plain`. */
export interface PageLook {
  layout?: Layout
  image?: FormImage
  /** How much of the background color covers a background image, from 0 to 90 percent. Default: 60. */
  shade?: number
}

export const FONTS = ['inherit', 'sans', 'humanist', 'geometric', 'serif', 'oldStyle', 'slab', 'condensed', 'rounded', 'mono'] as const
export const CORNERS = ['square', 'soft', 'round'] as const

/** How the whole form looks. Colors are six-digit hex, such as `#1f6feb`. */
export interface FormDesign {
  /** `page` shows a page at a time, `question` shows one question at a time. */
  display?: 'page' | 'question'
  background: string
  text: string
  /** Buttons, chosen answers and progress. */
  accent: string
  headingFont?: string
  bodyFont?: string
  corners?: (typeof CORNERS)[number]
  logo?: FormImage
}

export interface FormScreen extends PageLook {
  title?: LocalizedText
  message?: LocalizedText
  button?: LocalizedText
}
/** Shown after sending. The button only appears together with `url`. */
export interface Confirmation extends FormScreen {
  url?: string
}

export const defaultDesign: FormDesign = { display: 'page', background: '#ffffff', text: '#1c1c1e', accent: '#1d4ed8', headingFont: 'inherit', bodyFont: 'inherit', corners: 'soft' }
export const DEFAULT_SHADE = 60

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

/** A web address, or a path on the same site. Refuses `javascript:`, `data:` and `//host`. */
export function isSafeUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2_000 || !isStorable(value) || /[\s\\]/.test(value)) return false
  return /^\/(?!\/)/.test(value) || (/^https?:\/\//i.test(value) && URL.canParse(value))
}

const luminance = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = parseInt(color.slice(at, at + 2), 16) / 255
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** WCAG contrast between two colors, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}
/** `share` percent of `a` over `b`. */
export function mix(a: string, b: string, share: number): string {
  return '#' + [1, 3, 5].map((at) =>
    Math.round((parseInt(a.slice(at, at + 2), 16) * share + parseInt(b.slice(at, at + 2), 16) * (100 - share)) / 100).toString(16).padStart(2, '0')).join('')
}
/** Black or white, whichever reads better on the color. */
export const readableOn = (color: string) => (contrast(color, '#ffffff') >= contrast(color, '#000000') ? '#ffffff' : '#000000')

/** The lowest contrast text can get on a page, counting the brightest and darkest a picture can be behind it. */
export function textContrast(design: FormDesign, look: PageLook = {}): number {
  if (look.layout !== 'background' || !look.image) return contrast(design.text, design.background)
  const shade = look.shade ?? DEFAULT_SHADE
  return Math.min(...['#ffffff', '#000000'].map((pixel) => contrast(design.text, mix(design.background, pixel, shade))))
}

/** Where a video plays from, or undefined when the address isn't one we can show. */
export function videoSource(url: unknown): { kind: 'frame' | 'file'; src: string } | undefined {
  if (!isSafeUrl(url)) return
  if (/^[^?#]+\.(mp4|webm)([?#]|$)/i.test(url)) return { kind: 'file', src: url }
  if (!/^https:/i.test(url)) return
  const { hostname, pathname, searchParams } = new URL(url)
  const host = hostname.replace(/^(www|m)\./, '')
  const youtube = host === 'youtu.be' ? pathname.slice(1)
    : host === 'youtube.com' || host === 'youtube-nocookie.com' ? searchParams.get('v') ?? /^\/(?:embed|shorts|live)\/([^/]+)/.exec(pathname)?.[1] : undefined
  if (youtube && /^[\w-]{6,20}$/.test(youtube)) return { kind: 'frame', src: `https://www.youtube-nocookie.com/embed/${youtube}` }
  const vimeo = (host === 'vimeo.com' || host === 'player.vimeo.com') && /^\/(?:video\/)?(\d{5,12})(?:\/([0-9a-f]{6,20}))?\/?$/.exec(pathname)
  if (vimeo) return { kind: 'frame', src: `https://player.vimeo.com/video/${vimeo[1]}?dnt=1${vimeo[2] ? `&h=${vimeo[2]}` : ''}` }
}

const percent = (value: unknown, max = 100) => value === undefined || (typeof value === 'number' && value >= 0 && value <= max)
const IMAGE_KEYS = ['url', 'alt', 'focusX', 'focusY', 'media']

/** What is wrong with a picture, if anything. */
export function checkImage(value: unknown, checkAlt: (alt: unknown) => string | undefined): string | undefined {
  if (!isRecord(value) || !isSafeUrl(value.url)) return 'has no valid picture'
  const unknown = Object.keys(value).find((key) => !IMAGE_KEYS.includes(key))
  if (unknown) return `has an unknown property "${unknown}"`
  if (!percent(value.focusX) || !percent(value.focusY)) return 'has a focus point outside the picture'
  if (value.media !== undefined && typeof value.media !== 'string' && typeof value.media !== 'number') return 'points to an upload that is not valid'
  const alt = value.alt === undefined ? undefined : checkAlt(value.alt)
  return alt && `has a description that ${alt}`
}

/** What is wrong with a page's look: pairs of a property and a message. */
export function checkLook(value: Record<string, unknown>, checkAlt: (alt: unknown) => string | undefined): [string, string][] {
  const problems: [string, string][] = []
  if (value.layout !== undefined && !(LAYOUTS as readonly unknown[]).includes(value.layout)) problems.push(['layout', 'There is no such layout.'])
  if (!percent(value.shade, 90)) problems.push(['shade', 'The shade must be from 0 to 90.'])
  const image = value.image === undefined ? undefined : checkImage(value.image, checkAlt)
  if (image) problems.push(['image', `The picture ${image}.`])
  return problems
}

export function checkDesign(value: unknown, checkAlt: (alt: unknown) => string | undefined): [string, string][] {
  if (!isRecord(value)) return [['', 'The design is not valid.']]
  const problems: [string, string][] = []
  const keys = ['display', 'background', 'text', 'accent', 'headingFont', 'bodyFont', 'corners', 'logo']
  for (const key of Object.keys(value)) if (!keys.includes(key)) problems.push([key, `Unknown property "${key}".`])
  for (const key of ['background', 'text', 'accent']) if (!isColor(value[key])) problems.push([key, `The ${key} color must look like #1f6feb.`])
  if (value.display !== undefined && value.display !== 'page' && value.display !== 'question') problems.push(['display', 'Show the form by page or by question.'])
  // A site can add fonts of its own, so only the shape of the name is checked.
  for (const key of ['headingFont', 'bodyFont']) if (value[key] !== undefined && !(typeof value[key] === 'string' && /^([a-z][a-z0-9-]{0,49}\/)?[\w-]{1,40}$/.test(value[key] as string))) problems.push([key, 'The font name is not valid.'])
  if (value.corners !== undefined && !(CORNERS as readonly unknown[]).includes(value.corners)) problems.push(['corners', 'There is no such corner style.'])
  const logo = value.logo === undefined ? undefined : checkImage(value.logo, checkAlt)
  if (logo) problems.push(['logo', `The logo ${logo}.`])
  return problems
}
