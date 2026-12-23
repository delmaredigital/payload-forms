import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { getLiveForm } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'
import { de } from '@delmaredigital/payload-forms/languages/de'
import { fr } from '@delmaredigital/payload-forms/languages/fr'

/** `?lang=de` shows it in German. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lang?: string }> }) {
  const form = await getLiveForm(await getPayload({ config }), (await params).id)
  return form ? <PayloadForm form={form} locale={(await searchParams).lang} languages={{ de, fr }} fullPage /> : notFound()
}
