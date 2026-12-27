'use client'

import { Puck, type Config } from '@puckeditor/core'
import '@puckeditor/core/puck.css'
import { useEffect, useState } from 'react'
import { configFor } from '../config'

/** Puck's own editor, to try the Form block without payload-puck. "Publish" keeps the page in this browser tab. */
export default function Page() {
  const [config, setConfig] = useState<Config>()
  useEffect(() => setConfig(configFor(new URLSearchParams(location.search).get('lang'))), [])
  return config ? <Puck config={config} data={{ root: {}, content: [{ type: 'Heading', props: { id: 'h', text: 'A page made with Puck' } }] }} onPublish={(data) => { sessionStorage.setItem('page', JSON.stringify(data)); location.href = `/puck${location.search}` }} /> : null
}
