export const icons = {
  text: 'M3 4h10M8 4v9', long: 'M2 4h12M2 8h12M2 12h7', email: 'M2 4h12v9H2zM2 5l6 4 6-4', phone: 'M5 2h6v12H5zM7 12h2',
  url: 'M7 9a3 3 0 0 0 4 0l2-2a3 3 0 0 0-4-4M9 7a3 3 0 0 0-4 0L3 9a3 3 0 0 0 4 4', number: 'M6 2 5 14M11 2l-1 12M3 6h11M2 10h11',
  date: 'M2 4h12v10H2zM2 7h12M5 2v3M11 2v3', time: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 5v3l2 2', radio: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 6.5v3',
  checks: 'M2 2h12v12H2zM5 8l2 2 4-4', dropdown: 'M2 4h12v8H2zM9 7l1.5 2L12 7', home: 'M2 8l6-5 6 5M4 7v6h8V7', heading: 'M3 3h10M3 7h10M3 11h5',
  star: 'M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z', image: 'M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3M10.5 6h.01', video: 'M2 4h9v8H2zM11 7l3-2v6l-3-2',
  up: 'M8 13V3M4 7l4-4 4 4', down: 'M8 3v10M4 9l4 4 4-4', copy: 'M5 5h9v9H5zM2 11V2h9', bin: 'M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10',
  plus: 'M8 3v10M3 8h10', close: 'M4 4l8 8M12 4l-8 8', grip: 'M6 3h.01M10 3h.01M6 8h.01M10 8h.01M6 13h.01M10 13h.01', more: 'M3 8h.01M8 8h.01M13 8h.01',
  undo: 'M6 3 3 6l3 3M3 6h6a4 4 0 0 1 0 8H6', redo: 'M10 3l3 3-3 3M13 6H7a4 4 0 0 0 0 8h3', expand: 'M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4', shrink: 'M2 6h4V2M14 6h-4V2M2 10h4v4M14 10h-4v4',
  sum: 'M12 3H4l4 5-4 5h8', file: 'M4 2h5l3 3v9H4zM9 2v3h3M8 12V7.5M6 9.5l2-2 2 2', door: 'M4 14V2h8v12M2 14h12M9.5 8h.01', check: 'M3 8.5l3.5 3.5L13 4.5', custom: 'M6 2v3a1.5 1.5 0 0 0 3 0V2h5v5h-3a1.5 1.5 0 0 0 0 3h3v4H2V2z',
} as const
export type IconName = keyof typeof icons
