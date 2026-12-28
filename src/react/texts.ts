import { defaultMessages } from '../core/index.js'
import { localesFor } from '../core/util.js'

/** What every form can need. A form that asks for money loads the rest: see `paymentTexts.ts`. */
export const formTexts: Record<string, string> = {
  ...defaultMessages,
  start: 'Start',
  next: 'Continue',
  back: 'Back',
  submit: 'Send',
  sending: 'Sending…',
  requiredMark: '(required)',
  progress: 'Step {step} of {total}',
  chooseOne: 'Choose one',
  ratingValue: '{value} of {max}',
  chooseFile: 'Choose a file or drop it here',
  chooseFiles: 'Choose files or drop them here',
  fileLimit: 'up to {size}',
  fileSending: 'Sending…',
  fileReady: 'Ready',
  fileRemove: 'Remove {name}',
  thanksTitle: 'Thank you',
  thanksMessage: 'We’ve got your answers.',
  closedTitle: 'This form is closed',
  closedMessage: 'It isn’t taking answers anymore.',
  goneTitle: 'This is no longer available',
  goneMessage: 'The link you followed is for something that isn’t offered anymore.',
  nothingOffered: 'There is nothing to choose right now. Please try again later.',
  fullTitle: 'This is full',
  fullMessage: 'There are no places left.',
  fullWaiting: 'This is full. You can still send the form to join the waiting list.',
  waitingTitle: 'You’re on the waiting list',
  waitingMessage: 'We’ve got your answers. We’ll contact you if a place comes free.',
  placeLeft: '1 place left',
  placesLeftNow: '{count} places left',
  payNext: 'You’ll pay {amount} on the next page.',
  payContinue: 'Continue to payment',
  payTestMode: 'Test mode: no real money moves.',
  payUnknownTitle: 'We can’t check your payment right now',
  payUnknownMessage: 'We’ve got your answers. If you’ve paid already, don’t pay again.',
  payCheck: 'Check again',
  clearChoice: 'Clear',
  choiceIsFull: 'full',
  choiceWaiting: 'full, waiting list',
  choiceLeft: '{count} left',
  questionFailed: 'This question can’t be shown right now.',
  loadFailed: 'This form isn’t available right now.',
  addressLine1: 'Street address',
  addressLine2: 'Apartment, suite, etc. (optional)',
  addressCity: 'City',
  addressRegion: 'State or region',
  addressPostalCode: 'Postal code',
  addressCountry: 'Country',
  sendFailed: 'Your answers couldn’t be sent. They’re still here, so please try again.',
  sendOffline: 'You seem to be offline. Your answers are still here, so try again when you’re connected.',
  sendTooMany: 'Too many tries in a short time. Wait a few minutes, then send again.',
  sendRefused: 'We couldn’t confirm that you’re a person. Please try again.',
  sendNotAllowed: 'You don’t have access to this form.',
  sendTooLarge: 'Your answers are too long to send. Shorten them and try again.',
  formUpdated: 'This form was updated while you had it open. Check your answers, then send again.',
}

/** Texts by language, such as `{ de }` from `@delmaredigital/payload-forms/languages/de`. */
export type Languages = Readonly<Record<string, Readonly<Record<string, string>>>>
/** The texts for a language. `de-AT` also finds `de`, and nothing of another language. */
export function textsFor(languages: Languages | undefined, locale: string | undefined): Readonly<Record<string, string>> | undefined {
  if (!languages || !locale) return
  const same = (code: string) => Object.keys(languages).find((key) => key.toLowerCase().replaceAll('_', '-') === code)
  const found = localesFor(locale).map((code) => same(code.toLowerCase())).find((key) => key !== undefined)
  return found === undefined ? undefined : languages[found]
}

export type Texts = (key: string, values?: Record<string, string | number>) => string
export const createTexts = (custom: Record<string, string> = {}): Texts => (key, values = {}) =>
  (custom[key] ?? formTexts[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match))
