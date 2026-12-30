import type { Access, CollectionConfig, CollectionSlug, Payload, PayloadRequest, Where } from 'payload'
import type { ActionInfo, AnswerCheck, AnswerError, Answers, Chosen, FormDefinition, QuestionType, QuestionTypes } from '../core/index.js'
import type { Offered } from '../core/offers.js'
import type { FormAction } from './actions.js'
import type { ServerExtension } from './extensions.js'
import type { DraftOptions } from './drafts.js'
import type { Labels } from './labels.js'
import type { PaymentProvider } from './paymentProvider.js'
import type { ChoiceSource } from './sources.js'
import type { RateLimitStore } from './rateLimit.js'

export interface FormInfo {
  id: number | string
  title: string
  /** The stored form as it is at that moment, with every field you or another plugin added to it, such as a tenant. Relationships are ids. */
  doc: Readonly<Record<string, unknown>>
}

export interface VerifyArgs {
  req: PayloadRequest
  form: FormInfo
  /** Empty for a file, which is sent before the form is. */
  answers: Answers
  /** What the browser sent as `token`, such as a Turnstile token. */
  token: string | undefined
  /** What is being sent. With `uploads`, each file is checked too, with a token of its own. */
  sending: 'response' | 'file'
}

export interface SaveArgs {
  /** Give it to every call to Payload: that makes them part of the same transaction. */
  req: PayloadRequest
  form: FormInfo
  /** As it is stored, and `booking` for forms that can be full. */
  response: { id: number | string; answers: Answers; /** What was picked from a collection of yours, by question and choice, with the document it stands for. */ chosen?: Chosen; locale?: string; booking?: 'confirmed' | 'waiting'; /** What they have to pay. Nobody has paid yet when this runs. */ payment?: { amount: number; currency: string } }
}
/** What is wrong with the answers, by question id. Then nothing is stored, and the visitor sees it at the question. */
export type SaveResult = void | undefined | Record<string, AnswerError>

export interface FormsPluginOptions {
  /** Keeps the collections, so the database schema stays the same, but accepts no responses. */
  disabled?: boolean
  /**
   * The screen for building forms in the admin panel. `false` leaves Payload's
   * own fields. To add your own question types, fonts or themes to it, pass the
   * path of your component, such as `/forms/Builder#Builder`.
   */
  builder?: false | string
  /** Where a published form can be seen, for a link in the builder: `/forms/:id`. */
  formURL?: string
  /**
   * The name of the form block in your Puck config. With payload-puck 0.20 and its `resolvePuckData`, forms then arrive
   * with the page. Default: `Form`. `false` leaves loading them to the browser, as `access.respond` does.
   */
  puckBlock?: string | false
  /** The upload collection pictures are chosen from. Default: every upload collection. */
  media?: string | string[]
  /** Packages of question types, actions, settings and panels. */
  extensions?: readonly ServerExtension[]
  /** Question types to add, or to replace built-in ones and those of extensions (`seats/seatRow`). */
  questionTypes?: readonly QuestionType[]
  /** What an answer has to be like to be used for one of your actions. An input asks for one with `answerCheck`. Give the visitor's form the same ones. */
  answerChecks?: Readonly<Record<string, AnswerCheck>>
  /**
   * Collections that questions can take their choices from, such as courses. The form keeps only which one: what is on
   * offer, and how many places there are, is looked up each time. A document's places are shared by all forms that offer it.
   */
  choiceSources?: readonly ChoiceSource[]
  slugs?: Partial<Slugs>
  access?: {
    /**
     * Who builds forms and reads responses. Default: users of the admin panel.
     * It can return a query on forms, such as `{ tenant: { in: mine } }`.
     * Responses, files and everything else that belongs to a form follow the
     * form, also when another plugin or `overrides.forms` limits who sees it.
     * Those can only limit it: opening forms to more people never opens responses.
     * A condition on `_status` counts for the forms, and never opens what belongs to them.
     */
    manage?: Access
    /** Who may open and answer a published form. Default: everyone. */
    respond?: (args: { req: PayloadRequest; form: FormInfo }) => boolean | Promise<boolean>
    /**
     * Who sees answers to restricted questions. With this, editors can restrict a
     * question, and everyone else who reads responses is told that there is
     * something they can't see. It covers the API, the inbox, exports and files.
     * It can return a query on forms, for someone who sees them only on some.
     */
    readRestricted?: (args: { req: PayloadRequest }) => boolean | Where | Promise<boolean | Where>
  }
  /** Last say over the collections, for extra fields, hooks or admin settings. */
  overrides?: Partial<Record<keyof Slugs, (collection: CollectionConfig) => CollectionConfig>>
  /** What editors can have happen after someone sends a form. Emails are always offered. */
  followUps?: {
    /** Webhooks, records and anything else you allow: see `webhook` and `createRecord`. */
    actions?: readonly FormAction[]
    /** The sender of emails, or a function that picks one per form. Default: the one of Payload's email adapter. */
    from?: EmailSender | ((args: { payload: Payload; form: FormInfo }) => EmailSender | undefined | Promise<EmailSender | undefined>)
    /**
     * Keeps work going after the visitor got their reply: `after` from
     * `next/server`, or `waitUntil` on Vercel. Without it, the visitor waits
     * for the first try, five seconds at most.
     */
    background?: (work: () => Promise<unknown>) => void
  }
  /**
   * Lets forms ask for files. They are kept in a collection of their own, which
   * only those who read responses can open. Storage plugins work with it: use
   * the slug `form-files`, and list them after this plugin.
   */
  uploads?: boolean | {
    /** Largest file, in bytes. Default: 4,000,000, because Vercel stops requests at 4.5 MB. */
    maxBytes?: number
    /** Where files go when no storage plugin takes care of them. */
    staticDir?: string
    /**
     * Files that may wait for their form to be sent, per form. More are refused,
     * so nobody can fill up the storage. They are deleted after a day. Default: 1000.
     */
    maxWaiting?: number
  }
  /**
   * Lets forms ask for money: `stripePayments(…)` from `@delmaredigital/payload-forms/stripe`.
   * Without it, a form with a payment can't be published.
   */
  payments?: PaymentProvider
  /**
   * Counts how many people open, start and send each form, and on which page
   * they stop, for the Insights tab. Only plain numbers per day: no cookies and
   * nothing about who it was. `false` turns the counting and the tab off.
   */
  insights?: boolean
  /**
   * Lets editors describe a form and start from a draft that a model wrote. You
   * bring the model: the plugin sends nothing anywhere by itself. Editors see
   * the draft first, and publish the form themselves.
   */
  drafts?: DraftOptions
  responses?: {
    /**
     * Encrypts answers in the database. `true` uses a key made from Payload's
     * secret, a string is a key of your own. Losing it loses the answers. The
     * inbox can't search encrypted answers. Files are not encrypted.
     */
    encrypt?: boolean | string
  }
  submissions?: {
    /** Return false to refuse a response or a file. Use it for Turnstile, BotID or similar checks. */
    verify?: (args: VerifyArgs) => boolean | Promise<boolean>
    /**
     * Stores records of your own together with the response, in one transaction:
     * either all of it is stored or nothing. If it throws, the visitor is asked
     * to try again. Needs a database with transactions. For everything that may
     * come a moment later, use an action, which is also tried again by itself.
     *
     * It can run more than once for one response: on MongoDB, all of it begins
     * again when two people write the same thing at the same moment. Only what
     * the last run stores with `req` stays, so don't do anything here that a
     * transaction can't undo, such as sending an email.
     */
    save?: (args: SaveArgs) => SaveResult | Promise<SaveResult>
    /** Per form and visitor. Default: 30 in 10 minutes. `false` turns it off. */
    rateLimit?: false | {
      max?: number
      windowSeconds?: number
      /** Default: memory, counted separately by each server process. */
      store?: RateLimitStore
      /**
       * How many proxies of your own stand in front of the server. Default: 1.
       * It picks the entry of `x-forwarded-for`, counted from the end, that a
       * visitor cannot fake.
       */
      proxies?: number
      /** Who to count, instead of the address. Without a value, no limit applies. */
      visitor?: (req: PayloadRequest) => string | undefined
    }
    /** How long a form that was open before a change was published can still be sent. Default: 60. */
    graceMinutes?: number
    /** Largest request, in bytes. Default: 262144. */
    maxBodyBytes?: number
  }
}

export type EmailSender = string | { name?: string; address: string }

export interface Slugs {
  forms: string
  versions: string
  responses: string
  deliveries: string
  /** Internal: keeps two people from saving the same form at the same moment. */
  locks: string
  /** Internal: who has a place, for forms that can be full. */
  places: string
  /** Internal: how many people open a form and how far they get. Not with `insights: false`. */
  counts: string
  /** Only with `uploads`. */
  files: string
}

export interface FormsContext {
  options: FormsPluginOptions
  slugs: Record<keyof Slugs, CollectionSlug>
  /** The collection of the people who sign in to the admin panel. */
  users: CollectionSlug
  types: QuestionTypes
  /** The names of the types that the site and its extensions bring. Kept here, because Next.js can load our own twice. */
  custom: ReadonlySet<string>
  /** The plugin's own fields, by collection. Everything else was added by the site or another plugin. */
  fields: Map<string, ReadonlySet<string>>
  /** What the admin panel calls things. */
  labels: Labels
}

/** The live form as visitors get it. */
export interface LiveForm {
  id: number | string
  version: number
  definition: FormDefinition
  /** It takes no new answers. Only for someone who comes back from paying. */
  closed?: true
  /** Only when the site takes files. */
  maxFileBytes?: number
  /** For forms that ask for money. With `test`, no real money moves. */
  payment?: { test: boolean }
  /** The names of the `answerChecks` that answers have to pass here, by question id. */
  checks?: Record<string, string[]>
  /** The form tells the server how far visitors get, as plain numbers. */
  insights?: true
  /** For forms that can be full, as it was a moment ago. `form` stands for the form itself, `question:choice` for a choice. */
  places?: { full: string[]; /** Only if the form shows it. */ left?: Record<string, number> }
}

/** What a source offers right now, or why that can't be said. */
export type OfferedChoices = { choices: Offered[]; problem?: undefined } | { problem: string; choices?: undefined }

/** What the builder needs to know, passed through the admin's client config. */
export interface BuilderSettings {
  formURL?: string
  media?: string[]
  slugs: Slugs
  /** The collection of the people who can be given a response. */
  users?: string
  actions: ActionInfo[]
  encrypted: boolean
  uploads: boolean
  /** Whether the site can take payments. */
  payments?: boolean
  /** Whether the site says who sees restricted answers. */
  restricted?: boolean
  /** Whether a model can draft a form. */
  drafts?: boolean
  /** The collections that choices can come from. */
  sources?: { name: string; label: string }[]
  /** The extensions of the site. `admin` when they have a part in the admin panel. */
  extensions?: { name: string; version: number; admin?: boolean }[]
}
