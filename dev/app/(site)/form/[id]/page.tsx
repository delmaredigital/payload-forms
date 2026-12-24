import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { cache } from 'react'
import { getLiveForm, resolveText } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'
import { de } from '@delmaredigital/payload-forms/languages/de'
import { fr } from '@delmaredigital/payload-forms/languages/fr'

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[]>> }

// One read for the page and its title. `cache` only recognizes texts and numbers.
const read = cache(async (id: string, query: string) =>
  getLiveForm(await getPayload({ config }), id, { searchParams: JSON.parse(query) }))
const load = async ({ params, searchParams }: Props) => read((await params).id, JSON.stringify(await searchParams))

export async function generateMetadata(props: Props) {
  const definition = (await load(props))?.definition
  const title = resolveText(definition?.welcome?.title) || resolveText(definition?.pages[0]?.title)
  return title ? { title } : {}
}

/** The page from the README. Only here, `?lang=de` shows it in German. */
export default async function Page(props: Props) {
  const form = await load(props)
  return form ? <PayloadForm form={form} locale={(await props.searchParams).lang as string} languages={{ de, fr }} fullPage /> : notFound()
}
