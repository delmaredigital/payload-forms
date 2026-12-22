import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { getLiveForm } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const form = await getLiveForm(await getPayload({ config }), (await params).id)
  return form ? <PayloadForm form={form} fullPage /> : notFound()
}
