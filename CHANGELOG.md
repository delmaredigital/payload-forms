# Changelog

## [0.3.1] - 2026-12-31

### Security

- **Customers who may not enter the admin panel no longer manage forms.** Without `access.manage`, everyone in the collection of your admin users could build forms, and read and delete responses through the API, also those your `access.admin` rule keeps out of the panel. Now that rule counts here too. This affects sites with customers and staff in one collection, in all versions before. If you can't update yet, set `access.manage`. The same goes for users with an API key: one that `access.admin` keeps out now needs `access.manage` to work with forms.

## [0.3.0] - 2026-12-31

### Added

- Forms arrive with a Puck page, without code for it: with payload-puck 0.20 and its `resolvePuckData`, the plugin puts them into their blocks ([docs](https://plugins.delmaredigital.com/docs/forms/showing-forms#with-puck)). You no longer need `getFormsInPage` and a `FormsProvider` with `forms` there. With `access.respond`, forms still load in the browser, because only the API asks it.
- `puckBlock` in the plugin options, for a form block that isn't called `Form`. `false` turns this off.
- `FormLoader` takes a form your server has loaded, in `loaded`.

## [0.2.0] - 2026-12-28

Before you update, read [Upgrade to 0.2](https://plugins.delmaredigital.com/docs/forms/upgrade-0-2). Postgres and SQLite need a migration.

### Added

- Questions can take their choices from a collection, such as courses. The form follows the collection by itself. A course's places and its waiting list are shared by all forms that offer it, and calculations and payments can use its price ([docs](https://plugins.delmaredigital.com/docs/forms/collections)).
- `choiceSources` in the plugin options, and `choiceId` for links to a form with a course already chosen.
- Responses keep what people picked from a collection, with its name, its price and the document, in `chosen`. Actions, webhooks and `save` get it too, and `createRecord` can link to the document.
- Visitors read “This is no longer available” when a link leads to something that isn't offered anymore.

### Changed

- Someone who comes back to pay after their time was up, or whose money comes too late, no longer gets a place that others wait for.
- A form can't be published anymore if its calculation uses a question with choices, and none of them has a value. Forms that are live go on.
- `payClosedMessage` also fits a course that is no longer offered.

### Fixed

- A group that signed up before a form had a limit still counts as many people as it did.
- A response that is on its way while a form gets its first limit only gets a place if there is one. Sites with `save` keep a small gap.
- Changing a question with choices into another kind takes out rules that compared a choice, and asks again for the conditions of emails and actions.

## [0.1.5] - 2026-12-27

### Added

- Emails can say whether someone has a place or waits for one: insert “Place or waiting list” into the subject or the message. One email to your team can then cover both.
- Informal German (“du”) for visitors: `deInformal` from `@delmaredigital/payload-forms/languages/de-informal`.
- `createFormBlock` takes `editorTexts`, for what the Puck block says to editors in another language. For the form itself in the editor, pass `locale` and `languages`: the docs now say so.

### Fixed

- Emails say “Yes” and “No” in the language of the question. Actions and webhooks get them as before.
- An email about a response without a language shows its questions and answers in your site's default language, instead of any language they have.
- The list of forms in the Puck block says when it can't be loaded, instead of loading forever, and searching again retries.

## [0.1.4] - 2026-12-24

### Changed

- The inbox shows who a response is from right after the date, then its status, payment and place. Dates leave out the year when it is this one.
- The inbox says once that all payments are tests, instead of on every response. Disputed payments are red, like everything else that needs attention.
- The inbox and the insights appear in one step, with a placeholder in their shape, instead of moving while they load.
- The insights put questions with written answers together, because there is nothing to add up.
- Fewer and shorter hints in the builder. The number next to a choice now says that it means places.

## [0.1.3] - 2026-12-24

### Added

- `formBlock()` puts a form between the other blocks of a page, in Payload's `blocks` field and in rich text, and the `FormBlock` component shows it. `getFormsInPage` finds those forms too ([#2](https://github.com/delmaredigital/payload-forms/issues/2)).

### Fixed

- Leaving a page with a form no longer logs “useInsertionEffect must not schedule updates.” in Next.js ([#1](https://github.com/delmaredigital/payload-forms/issues/1)).

## [0.1.2] - 2026-12-24

### Added

- The inbox and the CSV export can filter payments by “Needs attention”: disputes, failed refunds, payments without a place, and those that came in twice or after the response was deleted.

### Fixed

- The Puck block keeps only which form it is. Before, the page also kept the form's name, which is only meant for your team, and everyone who can read the page through Payload's API could see it. To remove it from a page, choose the form again and publish the page.
- On a site without an email adapter, a follow-up no longer says that its email was sent. It says what is missing, and is tried again.
- On phones, undo and redo stay next to each other in the builder.

## [0.1.1] - 2026-12-23

### Fixed

- `createFormBlock()` works in a config that is read on the server, as payload-puck's `PageRenderer` and `HybridPageRenderer` do. Before, the build stopped with “Attempted to call createFormBlock() from the server but createFormBlock is on the client”.

## [0.1.0] - 2026-12-23

### Added

- Payload 4, from 4.0.0-beta.15. The same package works on Payload 3 and 4, and on 3 nothing changes. Before you move a site, read [Upgrade to Payload 4](https://plugins.delmaredigital.com/docs/forms/payload-4).
  - Published forms stay live, also on a site with several languages. Only if you gave `forms` a localized field of your own does Payload 4 keep the status per language, and then there is one step to do.
  - A form is still published and unpublished in every language at once.
- Payments with Stripe: a form can ask for a set price, a calculated one, or an amount people enter, such as a donation. Visitors pay on Stripe's own page, so no card number reaches your site. `payments: stripePayments({ … })`, from `@delmaredigital/payload-forms/stripe`.
  - It needs the package `stripe`, version 23, which is an optional peer dependency. Sites without payments don't need it.
  - With `payments`, responses get new columns, so Postgres and SQLite need a migration. Without, payments add none, but see “Fixed” below for one that every site needs. Set `serverURL` in your Payload config too, and `formURL` to send links to the payment page.
  - Only test keys work until you set `live: true`.
  - The server works out the amount, and only what Stripe says counts as paid. Hidden questions and numbers below zero can't lower it, and each number that counts toward a calculated price needs a lowest number and says whether it takes decimals. A place is kept while someone pays, and comes free when they don't.
  - Follow-ups of a form with a payment run once it's paid, unless the editor chooses otherwise.
  - Responses show, filter and export payments, refunds and disputes. They also say when a refund failed later on, which leaves the money with you.
  - An unpaid response can only be deleted once its payment page is closed. If someone pays for a response that is gone, or pays twice, the inbox shows it.
  - A key that Stripe refuses closes the forms that need it, and a key without a permission is named in the builder and the log. While Stripe just can't be reached, forms stay open.
  - Someone who comes back from paying sees how that went, also when the form has closed or was unpublished meanwhile. Pass the `searchParams` of your page to `getLiveForm` for that, as in the README. `FormLoader` does it by itself.
  - `onPaid` of `PayloadForm` runs when someone is back from paying and the money has arrived.
  - Visitors load the part about paying only with a form that asks for money.
  - On a site for several tenants, `account` and `keys` give each its own Stripe account.
- Insights, next to Responses: how many people opened, started and sent a form, on which page they stop, and a summary of each question. It counts without cookies and stores only plain numbers per day. `insights: false` turns it off.
  - This adds the collection `form-counts`, so Postgres needs a migration, and a new tab, so run `payload generate:importmap`.
  - Only those who may read a form's responses see its insights, and numbers that would give away a restricted answer are left out.
- Editors can describe a form, or paste an old one, and start from a draft written by a model you bring: `drafts.generate`. The plugin sends nothing anywhere by itself, and nothing is saved until the editor uses the draft.
- Places: a form or a single choice closes when it's full. One response can take several places, and visitors can see how many are left.
- A waiting list. Your team gives and cancels places under Responses, and each follow-up says whether it's for those who have a place, those who wait, or everyone.
- Links that fill in answers, such as `/register?course=bread`, and hidden questions that only a link or your page answers. The builder writes the links.
- `fill`, a prop of `PayloadForm` and `FormLoader`, for answers your page already knows.
- Calculations: a question that adds up a price or points from earlier answers. Visitors see the result as they go, rules can use it, and the server works it out again.
- Visitors can take back their answer to an optional question with one choice.
- Stages of your own between “New” and “Done”, such as “Interview”, set per form. The inbox filters by them, moves several responses at once, and the CSV export has their names.
- Responses can be assigned to someone on your team.
- The buttons and messages of the form in German, Spanish, French, Italian, Dutch and Portuguese: `languages={{ de }}` on `FormsProvider`, from `@delmaredigital/payload-forms/languages/de`.
- The builder, the responses and the insights in German, Spanish and French. Each person sees the language they chose in Payload, once it's among the `i18n.supportedLanguages` of your Payload config.
  - `i18n.translations.<language>.payloadForms` in that config changes a text or adds a language, by the English text.
  - Extensions translate their panels with `translations` in `createAdminExtension` and the hook `useT`. `FormBuilder` takes `translations` too.
- `submissions.save`, also for extensions, stores your own records together with a response: either all of it or nothing. It needs a database with transactions. On MongoDB that is a replica set, and `save` can run more than once for one response. The same goes for actions with `transaction: true`.
- `fromFormBuilder` turns upload fields into file questions when you give it `payload` and `uploads` is on.
- MongoDB, with and without a replica set. All server tests also run on a MongoDB 8.2 server, on Payload 3 and 4.
  - Payload's adapter leaves out some conditions, such as `{ 'tenant.name': { exists: false } }`. In your rules, the plugin looks these up itself.

### Changed

- Your access rules are read more strictly than Payload reads them. Payload leaves out a condition it can't read, in any collection, so a rule such as `{ tenant: { in: user.tenants } }` showed everything to someone whose `tenants` is missing. The same went for an operator that doesn't exist, also inside a condition as a value (`{ contains: { … } }`), and an id that can't be one could match forms without any. On SQL databases it also went for what comes after some operators in one condition, such as `{ not_equals: 'a', equals: 'b' }`. In the rules you give the plugin (`access` and `overrides`), and in the `where` of `getLiveForm`, `getFormsInPage` and `deleteForms`, nothing meets what can't be read now, and every operator counts. The log names what can't be read.
  - A missing part, such as `{ or: [undefined] }`, counts as not met, and so does what the databases read in different ways: `near`, `null` in a list of relationships, `null` with "more" or "less than", and anything but `equals` for which collection a relationship points to.
  - Rules that another plugin adds after `formsPlugin` still go to Payload as they are, except where they decide who sees what belongs to a form.
- In the same places, `{ or: [] }` now matches nothing. This differs from Payload on purpose, which reads it as no condition: `{ or: user.teams.map(…) }` showed everything to someone without teams. `{ and: [] }` is still no condition.
- A rule can allow several thousand forms per person, not tens of thousands: beyond that, the database refuses the list, and nothing is shown.
- What a rule looks at in a localized field now counts in the site's default language. Before, `?locale=` in a request chose the language, and with it what the rule saw.

### Fixed

- Saving a response, for example a note, no longer undoes what the server or a colleague changed at the same moment, such as a place, a payment, a status, a stage or who it is assigned to. No update through Payload writes the plugin's own bookkeeping anymore, so a follow-up that was sent isn't sent again.
  - The status of a follow-up in the log (`form-deliveries`) has a default value in the database now. Every site on Postgres or SQLite needs a migration for it.
  - While developing on SQLite, where Payload changes the database by itself, the first start can stop with “index … already exists”. Nothing is lost: start it again.
- On a MongoDB replica set, saving or deleting a response no longer fails when something else changes it at the same moment. It starts again by itself, with your hooks too. The Local API and GraphQL still give MongoDB's error.
- Restoring a version of a form that differs from the published one only in its settings, such as how long responses are kept, no longer fails with “The following fields are invalid: Number, Definition”.
- On a database without transactions, deleting a response no longer reports a failure when the response is gone and only its place could not be given back yet.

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
