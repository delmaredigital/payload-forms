import { defaultMessages } from '../core/index.js'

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

export type Texts = (key: string, values?: Record<string, string | number>) => string
export const createTexts = (custom: Record<string, string> = {}): Texts => (key, values = {}) =>
  (custom[key] ?? defaultTexts[key] ?? key).replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match))
