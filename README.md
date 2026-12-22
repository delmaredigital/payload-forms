# payload-forms

Forms for [Payload CMS](https://payloadcms.com): questions, rules that show or hide them, published versions, and responses checked on the server.

> **In development and not on npm yet.** The engine works. The form builder, the visitor-facing form, emails and the Puck block are still to come.

This is a separate plugin from Payload's own `@payloadcms/plugin-form-builder`. If both are installed, rename a collection with the `slugs` option, because both use `forms`.

## Setup

```ts
import { formsPlugin } from '@delmaredigital/payload-forms'

export default buildConfig({
  plugins: [formsPlugin()],
})
```

This adds three collections:

| Collection | Holds | Who can write |
| --- | --- | --- |
| `forms` | The form your team edits, with drafts | Admin users |
| `form-versions` | A permanent copy of each published version | Nobody; written on publish |
| `form-responses` | Checked answers, tied to the version they belong to | Nobody; written by the submit route |

## How it works

1. **Publishing** checks the whole form. If the questions changed, it stores a new version.
2. **`GET /api/forms/:id/live`** returns the published form. Nothing else about a form is public.
3. **`POST /api/forms/:id/submit`** checks the answers against the saved version, drops answers to hidden or unknown questions, and stores the rest.

```ts
await fetch(`/api/forms/${id}/submit`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    version: form.version,
    key: crypto.randomUUID(), // Keep it when retrying: the response is stored once.
    answers: { email: 'ada@example.com' },
  }),
})
```

`evaluateForm` from `@delmaredigital/payload-forms/core` runs the same checks in the browser and has no server code in it.

## Development

```bash
pnpm test             # SQLite
pnpm test:postgres    # A throwaway Postgres; needs initdb and pg_ctl
pnpm test:payload-4   # Payload 4 beta; first run pnpm install --ignore-workspace in compat/payload-4
```
