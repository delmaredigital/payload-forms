import type { CSSProperties } from 'react'
import { contrast, defaultDesign, mix, readableOn, type FormDesign } from '../core/index.js'

/** Fonts people already have, so a form loads nothing from another company. */
export const fontStacks: Record<string, string> = {
  inherit: 'inherit',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  humanist: 'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", source-sans-pro, sans-serif',
  geometric: 'Avenir, "Avenir Next", Montserrat, Corbel, "URW Gothic", source-sans-pro, sans-serif',
  serif: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif',
  oldStyle: '"Iowan Old Style", "Palatino Linotype", "URW Palladio L", P052, Palatino, serif',
  slab: 'Rockwell, "Rockwell Nova", "Roboto Slab", "DejaVu Serif", "Sitka Small", serif',
  condensed: 'Bahnschrift, "DIN Alternate", "Franklin Gothic Medium", "Nimbus Sans Narrow", sans-serif-condensed, sans-serif',
  rounded: 'ui-rounded, "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, Manjari, "Arial Rounded MT Bold", Calibri, sans-serif',
  mono: 'ui-monospace, "Cascadia Code", "Source Code Pro", Menlo, Consolas, monospace',
}

/** The first share of `text` over `background`, from `from` percent up, that reaches a contrast. */
function shade(text: string, background: string, from: number, wanted: number): string {
  for (let share = from; share < 100; share += 4) {
    const color = mix(text, background, share)
    if (contrast(color, background) >= wanted) return color
  }
  return text
}

/** Works every color out from the three a person picks, so lines, hints and errors stay readable on any background. */
export function lookVariables(design: FormDesign = defaultDesign, fonts: Record<string, string> = {}): CSSProperties {
  const { background, text, accent, corners = 'soft' } = design
  const field = mix(background, '#ffffff', 92)
  const errors = ['#b3261e', '#d32f2f', '#ff8a80', '#ffb4ab', '#ffffff', '#000000']
  const font = (name = 'inherit') => fonts[name] ?? fontStacks[name] ?? 'inherit'
  return {
    // For the parts browsers draw: date pickers, scrollbars, empty radio buttons.
    colorScheme: readableOn(background) === '#ffffff' ? 'dark' : 'light',
    '--pf-bg': background,
    '--pf-text': text,
    '--pf-muted': shade(text, background, 68, 4.6),
    '--pf-line': shade(text, background, 40, 3.1),
    '--pf-soft': mix(text, background, 14),
    '--pf-field': field,
    '--pf-accent': accent,
    '--pf-on-accent': readableOn(accent),
    // An accent that disappears on the background can't show what is chosen.
    '--pf-mark': contrast(accent, field) >= 3 ? accent : text,
    '--pf-error': errors.find((color) => contrast(color, background) >= 4.5),
    '--pf-heading-font': font(design.headingFont),
    '--pf-body-font': font(design.bodyFont),
    '--pf-radius': { square: '0px', soft: '8px', round: '16px' }[corners],
    '--pf-button-radius': { square: '0px', soft: '8px', round: '999px' }[corners],
  } as CSSProperties
}
