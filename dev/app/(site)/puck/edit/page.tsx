'use client'

import { Puck } from '@puckeditor/core'
import '@puckeditor/core/puck.css'
import { config } from '../config'

/** Puck's own editor, to try the Form block without payload-puck. "Publish" keeps the page in this browser tab. */
export default function Page() {
  return <Puck config={config} data={{ root: {}, content: [{ type: 'Heading', props: { id: 'h', text: 'A page made with Puck' } }] }} onPublish={(data) => { sessionStorage.setItem('page', JSON.stringify(data)); location.href = '/puck' }} />
}
