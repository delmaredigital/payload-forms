# Changelog

## [0.0.3] - 2026-12-23

### Changed

- A fuller README with pictures, requirements and setup steps, a security policy, and a clearer description and keywords on npm. The code is the same as in 0.0.2.

## [0.0.2] - 2026-12-23

### Changed

- Releases are now built and published by GitHub, so npm can show where each one came from. The code is the same as in 0.0.1.

## [0.0.1] - 2026-12-23

### Added

- The form engine: question types, rules, pages, published versions, and a public route that checks every response on the server.
- The form builder in the admin panel, with themes, page layouts, templates, rules and a test mode.
- `PayloadForm` and `FormLoader` to show forms with React, and a Puck block.
- Follow-ups: emails, signed webhooks and new records, with retries and a log.
- A responses inbox with search, status, notes, CSV export, automatic deletion and optional encryption.
- File questions, with checked content and private storage, when `uploads` is on.
- Extensions: one package that adds question types, actions, automatic follow-ups, checks, and panels in the builder and the inbox.
  - What an extension adds is stored under its own name, such as `newsletter/subscribe`, so it can't change the site's forms or take over another extension's work.
  - `version` and `migrate` bring what an older version kept up to date when it is read.
  - `answerChecks` let an action ask more of an answer, only on forms that use it.
  - The list of pages and questions in the builder can be replaced or added to.
  - `FormsProvider` takes the visitor's part once for the whole site.
- Restricted questions: `access.readRestricted` says who sees their answers. They are left out of the API, the inbox, exports, search, emails and files for everyone else.
- Several tenants on one site, with `@payloadcms/plugin-multi-tenant` or a rule of your own. Responses, files, follow-ups and published versions are open only to those who may see their form.
  - `access.manage` and `access.readRestricted` can return a query on forms.
  - `getLiveForm` and `getFormsInPage` take `where`, so a page shows only its own tenant's forms.
  - Your code gets the stored form as `form.doc`, and `followUps.from` can be a function.
  - `deleteForms` deletes forms together with their responses.
- `fromFormBuilder`, to move forms from `@payloadcms/plugin-form-builder`.
