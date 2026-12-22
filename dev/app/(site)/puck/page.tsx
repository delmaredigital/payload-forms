'use client'

import { Render, type Data } from '@puckeditor/core'
import { useEffect, useState } from 'react'
import { config } from './config'

export default function Page() {
  const [data, setData] = useState<Data>()
  useEffect(() => setData(JSON.parse(sessionStorage.getItem('page') ?? '{"root":{},"content":[]}')), [])
  return data ? <Render config={config} data={data} /> : null
}
