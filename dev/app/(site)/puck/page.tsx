'use client'

import { Render, type Config, type Data } from '@puckeditor/core'
import { useEffect, useState } from 'react'
import { configFor } from './config'

export default function Page() {
  const [page, setPage] = useState<{ config: Config; data: Data }>()
  useEffect(() => setPage({ config: configFor(new URLSearchParams(location.search).get('lang')), data: JSON.parse(sessionStorage.getItem('page') ?? '{"root":{},"content":[]}') }), [])
  return page ? <Render {...page} /> : null
}
