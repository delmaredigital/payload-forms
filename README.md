# payload-forms

A form builder for [Payload CMS](https://payloadcms.com): build good-looking forms in the admin panel, with rules, pages, templates and follow-ups. Every response is checked on the server.

> **Prerelease.** Expect API changes and database migrations before 1.0. Read the [known limitations](https://plugins.delmaredigital.com/docs/forms/known-limitations) first.

```bash
pnpm add @delmaredigital/payload-forms
```

- **Visual builder** with drag and drop, undo, rules that read as sentences, and a test mode that explains them
- **Design:** themes, page layouts with pictures, welcome and thank-you pages, a page or a question at a time
- **Templates**, and any form can become one
- **Follow-ups:** emails, signed webhooks and new records, with rules, retries and a log
- **Responses inbox** with search, notes, CSV export, optional encryption and automatic deletion
- **Insights:** how many people open, start and send a form, where they stop, and a summary of each question, without cookies
- **Payments** with Stripe: a course, an event or a donation, with places kept while people pay
- **File uploads** that only your team can open
- **Published versions:** every response stays tied to the form the visitor saw
- **React component and Puck block** to show forms
- **Extensions** that add question types, actions, settings and panels as one package

This is a separate plugin from Payload's own `@payloadcms/plugin-form-builder`. If both are installed, rename a collection with the `slugs` option, because both use `forms`. `fromFormBuilder` converts its forms.

## Setup

```ts
import { formsPlugin } from '@delmaredigital/payload-forms'

export default buildConfig({
  plugins: [formsPlugin({ formURL: '/forms/:id' })],
})
```

Then run `payload generate:importmap`, and show a form, for example in `app/(frontend)/forms/[id]/page.tsx`:

```tsx
import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { getLiveForm } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[]>> }

export default async function Page({ params, searchParams }: Props) {
  const form = await getLiveForm(await getPayload({ config }), (await params).id, { searchParams })
  return form ? <PayloadForm form={form} fullPage /> : notFound()
}
```

Read the documentation at [plugins.delmaredigital.com/docs/forms](https://plugins.delmaredigital.com/docs/forms).

## Development

```bash
pnpm build && pnpm dev # A test site on port 3210; rebuild to see changes
pnpm test             # SQLite
pnpm test:postgres    # A throwaway Postgres; needs initdb and pg_ctl
pnpm test:mongodb     # A throwaway MongoDB replica set; needs mongod, or MONGOD=path/to/it. STANDALONE=1 for one without transactions.
MONGODB_URL=mongodb://127.0.0.1:27017 pnpm test   # Your own MongoDB. Add /?replicaSet=rs0 to test with transactions.
MONGODB_URL=fake pnpm test                        # No MongoDB: Payload's adapter on a stand-in. Or fake-replica.
pnpm test:payload-4   # Payload 4 beta; first run pnpm install --ignore-workspace in compat/payload-4
```
