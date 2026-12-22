'use client'

import type { Config } from '@puckeditor/core'
import { createFormBlock } from '@delmaredigital/payload-forms/puck'

export const config: Config = {
  components: {
    Form: createFormBlock(),
    Heading: { fields: { text: { type: 'text' } }, defaultProps: { text: 'A page made with Puck' }, render: ({ text }) => <h1 style={{ padding: 32, margin: 0 }}>{text}</h1> },
  },
}
