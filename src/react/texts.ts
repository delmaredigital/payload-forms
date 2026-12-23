import { defaultMessages } from '../core/index.js'
import { localesFor } from '../core/util.js'

/** Every English text the form shows by itself. Pass your own through `messages`. */
export const defaultTexts: Record<string, string> = {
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
  payLeavingTitle: 'Taking you to the payment page…',
  payLeavingMessage: 'We’ve got your answers. You’ll pay {amount} there.',
  payOpen: 'Open the payment page',
  payCheckingTitle: 'Checking your payment…',
  payCheckingMessage: 'This usually takes a few seconds.',
  paySlowTitle: 'Your payment hasn’t shown up yet',
  paySlowMessage: 'It can take a few minutes. Please don’t pay again.',
  payUnknownTitle: 'We can’t check your payment right now',
  payUnknownMessage: 'We’ve got your answers. If you’ve paid already, don’t pay again.',
  payCheck: 'Check again',
  payOpenTitle: 'You haven’t paid yet',
  payOpenMessage: 'We’ve got your answers. Pay to finish.',
  payUntil: 'Your place is kept until {time}.',
  payNow: 'Pay {amount}',
  payChange: 'Change my answers',
  payFailed: 'The payment page couldn’t be opened. Your answers are saved. Try again in a moment.',
  payOffline: 'You seem to be offline. Try again when you’re connected.',
  payPaid: 'Paid: {amount}',
  payOnItsWayTitle: 'Your payment is on its way',
  payOnItsWayMessage: 'It can take a few days to arrive. If you were given instructions for paying, follow them.',
  payFailedTitle: 'Your payment didn’t go through',
  payFailedMessage: 'We’ve got your answers, but no money arrived. You can try again.',
  payFullTitle: 'There are no places left',
  payFullMessage: 'Your place was only kept while the payment page was open. You haven’t paid anything.',
  payNoPlaceTitle: 'You’ve paid, but you don’t have a place',
  payNoPlaceMessage: 'We’ve got your answers and your {amount}. We’ll contact you about it.',
  payClosedTitle: 'You can’t pay for this anymore',
  payClosedMessage: 'The form was closed, or your place was canceled. You haven’t paid anything.',
  payRefundedTitle: 'Your payment was refunded',
  payRefundedMessage: 'It can take a few days until the money is back.',
  payPretendTitle: 'Here they would pay {amount}',
  payPretendMessage: 'Stripe’s payment page opens at this point. In this test, nothing is paid.',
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
  (custom[key] ?? defaultTexts[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match))
