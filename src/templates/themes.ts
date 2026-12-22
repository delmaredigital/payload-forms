import type { FormDesign } from '../core/index.js'

export interface Theme {
  id: string
  name: string
  design: FormDesign
}

const theme = (id: string, name: string, background: string, text: string, accent: string, headingFont: string, bodyFont: string, corners: FormDesign['corners']): Theme =>
  ({ id, name, design: { background, text, accent, headingFont, bodyFont, corners } })

/** Starting points. Picking one copies its values, so changing this list never changes a saved form. */
export const themes: readonly Theme[] = [
  theme('site', 'Your site', '#ffffff', '#1c1c1e', '#1d4ed8', 'inherit', 'inherit', 'soft'),
  theme('paper', 'Plain', '#ffffff', '#17181a', '#17181a', 'sans', 'sans', 'square'),
  theme('dusk', 'Dusk', '#24123c', '#fff4e6', '#ffc55c', 'serif', 'humanist', 'soft'),
  theme('orchard', 'Orchard', '#eef6e6', '#173a24', '#1f7a43', 'rounded', 'humanist', 'round'),
  theme('signal', 'Signal', '#ff7350', '#1a0a05', '#1a0a05', 'condensed', 'sans', 'square'),
  theme('kiln', 'Kiln', '#fff6df', '#1b2559', '#2447b8', 'slab', 'humanist', 'soft'),
  theme('lake', 'Lake', '#e7eefb', '#152a4e', '#c8352c', 'geometric', 'geometric', 'round'),
  theme('midnight', 'Midnight', '#0d1117', '#eef2f7', '#57d9a3', 'sans', 'sans', 'soft'),
]
