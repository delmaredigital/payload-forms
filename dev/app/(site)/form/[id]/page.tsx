import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { getLiveForm } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'
import { de } from '@delmaredigital/payload-forms/languages/de'
import { fr } from '@delmaredigital/payload-forms/languages/fr'

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[]>> }

/** The page from the README. Only here, `?lang=de` shows it in German. */
export default async function Page({ params, searchParams }: Props) {
  const form = await getLiveForm(await getPayload({ config }), (await params).id, { searchParams })
  return form ? <PayloadForm form={form} locale={(await searchParams).lang as string} languages={{ de, fr }} fullPage /> : notFound()
}
