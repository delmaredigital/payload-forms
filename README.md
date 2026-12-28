# @delmaredigital/payload-forms

A visual form builder plugin for [Payload CMS](https://payloadcms.com). Editors build good-looking forms in the admin panel, with rules, pages, templates and follow-ups. Every response is checked on the server and stays in your own database.

![The form builder in the Payload admin: pages and questions on the left, the form in the middle, and the selected question's settings on the right](https://plugins.delmaredigital.com/images/forms/builder.png)

**Documentation:** [plugins.delmaredigital.com/docs/forms](https://plugins.delmaredigital.com/docs/forms) · [Overview](https://plugins.delmaredigital.com/forms)

[![npm version](https://img.shields.io/npm/v/@delmaredigital/payload-forms)](https://www.npmjs.com/package/@delmaredigital/payload-forms) [![MIT license](https://img.shields.io/npm/l/@delmaredigital/payload-forms)](LICENSE) [![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/delmaredigital/payload-forms)

> **Prerelease.** Expect API changes and database migrations before 1.0. Read the [known limitations](https://plugins.delmaredigital.com/docs/forms/known-limitations) first.

## Features

- **Visual builder** with drag and drop, undo, rules that read as sentences, and a test mode that explains them
- **Design:** themes, page layouts with pictures, welcome and thank-you pages, a page or a question at a time
- **Templates**, and any form can become one
- **Follow-ups:** emails, signed webhooks and new records, with rules, retries and a log
- **Responses inbox** with search, notes, CSV export, optional encryption and automatic deletion
- **Insights:** how many people open, start and send a form, where they stop, and a summary of each question, without cookies
- **Payments** with Stripe: a course, an event or a donation, with places kept while people pay
- **Places and waiting lists**, for a whole form or for each choice
- **Choices from your collections**, such as courses, with places that all forms share and prices that follow the collection
- **Drafts from a description**, written by an AI model you bring
- **Several languages** for your visitors and for the builder
- **File uploads** that only your team can open
- **Published versions:** every response stays tied to the form the visitor saw
- **Several tenants** on one site, each with their own forms and responses
- **React component, and a block** for Payload's pages and rich text or for Puck, to show forms
- **Extensions** that add question types, actions, settings and panels as one package

## Forms people enjoy filling in

| Event sign-up | Registration |
|---|---|
| ![A community supper sign-up, with a picture of a long table under string lights behind the text](https://plugins.delmaredigital.com/images/forms/event-form.png) | ![A weekend registration, with the text on the left and a picture of a cabin by a lake on the right](https://plugins.delmaredigital.com/images/forms/registration-form.png) |

Start from a template and change everything about it:

![The template picker: contact, event sign-up, volunteer sign-up, feedback, application, registration and internal request](https://plugins.delmaredigital.com/images/forms/templates.png)

Choose a theme, a layout and a picture for each page:

![The Design tab, with themes on the left and the form with a picture beside its questions](https://plugins.delmaredigital.com/images/forms/design.png)

| Try the rules before you publish | Read the responses next to the form |
|---|---|
| ![Test mode, showing why each question is shown or hidden and what would be stored](https://plugins.delmaredigital.com/images/forms/test-mode.png) | ![The responses inbox, with one response open](https://plugins.delmaredigital.com/images/forms/responses.png) |

## Install

```bash
pnpm add @delmaredigital/payload-forms
```

### Requirements

| Dependency | Version |
|------------|---------|
| `payload` and `@payloadcms/ui` | 3.97.0 or later 3.x, or 4.0.0-beta.15 or later 4.x |
| `next` | >= 15.2.9 and < 17 |
| `react` | 19 |
| `node` | >= 22.23.5 |
| Database | Postgres, SQLite or MongoDB |

Payload 4 is in beta and itself needs newer versions: Node 24.22.3, Next.js 16.4.5 and React 19.3.1. Moving a site from Payload 3? See [Upgrade to Payload 4](https://plugins.delmaredigital.com/docs/forms/payload-4).

## Quick Start

### 1. Add the plugin

```ts
// src/payload.config.ts
import { buildConfig } from 'payload'
import { formsPlugin } from '@delmaredigital/payload-forms'

export default buildConfig({
  // ...
  plugins: [formsPlugin({ formURL: '/forms/:id' })],
})
```

### 2. Update the import map and the database

```bash
npx payload generate:importmap
```

On Postgres or SQLite in production, also create and run a migration:

```bash
npx payload migrate:create
npx payload migrate
```

### 3. Show forms on your site

```tsx
// app/(frontend)/forms/[id]/page.tsx
import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { cache } from 'react'
import { getLiveForm, resolveText } from '@delmaredigital/payload-forms'
import { PayloadForm } from '@delmaredigital/payload-forms/react'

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

export default async function Page(props: Props) {
  const form = await load(props)
  return form ? <PayloadForm form={form} fullPage /> : notFound()
}
```

### 4. Run the regular tasks

Nothing runs by itself. Call `runFormTasks` every few minutes, so failed follow-ups are tried again and old responses are deleted. The [installation guide](https://plugins.delmaredigital.com/docs/forms/installation) has a route you can copy.

## Moving from Payload's form builder

This is a separate plugin from Payload's own `@payloadcms/plugin-form-builder`. `fromFormBuilder` [converts its forms](https://plugins.delmaredigital.com/docs/forms/moving). If both are installed, rename a collection with the `slugs` option, because both use `forms`.

## Our other Payload plugins

- [payload-puck](https://github.com/delmaredigital/payload-puck): visual page builder. The forms plugin has a block for it.
- [payload-better-auth](https://github.com/delmaredigital/payload-better-auth): sign-in with Better Auth
- [payload-page-tree](https://github.com/delmaredigital/payload-page-tree): folders and nested page URLs
- [payload-experiments](https://github.com/delmaredigital/payload-experiments): A/B testing

## Development

```bash
pnpm build && pnpm dev # A test site on port 3210; rebuild to see changes
pnpm test             # SQLite
pnpm test:postgres    # A throwaway Postgres; needs initdb and pg_ctl
pnpm test:mongodb     # A throwaway MongoDB replica set; needs mongod, or MONGOD=path/to/it. STANDALONE=1 for one without transactions.
MONGODB_URL=mongodb://127.0.0.1:27017 pnpm test   # Your own MongoDB. Add /?replicaSet=rs0 to test with transactions.
MONGODB_URL=fake pnpm test                        # No MongoDB: Payload's adapter on a stand-in. Or fake-replica.
pnpm typecheck        # Against Payload 3

# Payload 4: first run pnpm install --ignore-workspace in compat/payload-4
pnpm typecheck:payload-4
pnpm test:payload-4
PAYLOAD_MAJOR=4 PAYLOAD_DISABLE_DEPENDENCY_CHECKER=true pnpm test:postgres   # Or test:mongodb
```

## Security

Please report vulnerabilities privately. See the [security policy](https://github.com/delmaredigital/payload-forms/blob/main/SECURITY.md).

## License

MIT
