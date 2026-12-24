import config from '@payload-config'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { getFormsInPage } from '@delmaredigital/payload-forms'
import { FormLoader, FormsProvider } from '@delmaredigital/payload-forms/react'

type Block = { id: string; blockType: 'form'; form?: number | null } | { id: string; blockType: 'text'; text: string }

/** A page made of Payload's own blocks, one of them a form. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const payload = await getPayload({ config })
  const page = await payload.findByID({ collection: 'pages' as never, id: (await params).id, disableErrors: true, overrideAccess: true }) as { layout?: Block[] } | null
  if (!page) notFound()
  return (
    <FormsProvider forms={await getFormsInPage(payload, page.layout)}>
      <main style={{ maxWidth: 720, margin: '0 auto', padding: 24 }}>
        <Link href="/puck">Another page</Link>
        {page.layout?.map((block) => block.blockType === 'text' ? <p key={block.id}>{block.text}</p> : block.form && <FormLoader key={block.id} id={block.form} />)}
      </main>
    </FormsProvider>
  )
}
