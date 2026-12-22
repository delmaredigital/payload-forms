import { notFound } from 'next/navigation'
import { PayloadForm } from '@delmaredigital/payload-forms/react'
import { templates } from '@delmaredigital/payload-forms/templates'

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const template = templates.find((entry) => entry.id === id)
  return template ? <PayloadForm form={{ id, version: 1, definition: template.definition }} fullPage /> : notFound()
}
