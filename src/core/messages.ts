import type { AnswerError } from './types.js'
import { formatMoney } from './payment.js'
import { localeTag } from './util.js'

/** English texts for answer errors. A site can pass its own for other languages. */
export const defaultMessages: Record<string, string> = {
  required: 'Answer this question.',
  mustBeChecked: 'Check this box to continue.',
  invalid: 'This answer can’t be used.',
  tooLong: 'Use {limit} characters or fewer.',
  tooShort: 'Use at least {limit} characters.',
  email: 'Enter an email address, such as name@example.com.',
  phone: 'Enter a phone number.',
  url: 'Enter a web address that starts with https://.',
  number: 'Enter a number.',
  notWhole: 'Enter a whole number.',
  tooSmall: 'Enter {limit} or more.',
  tooLarge: 'Enter {limit} or less.',
  date: 'Enter a date.',
  tooEarly: 'Enter {limit} or a later date.',
  tooLate: 'Enter {limit} or an earlier date.',
  time: 'Enter a time.',
  notAChoice: 'Pick one of the choices.',
  tooFew: 'Pick at least {limit}.',
  tooMany: 'Pick {limit} or fewer.',
  fileType: 'This kind of file can’t be used. Choose one of these: {limit}.',
  fileTooLarge: 'This file is too large. It can have up to {limit} MB.',
  fileEmpty: 'This file is empty.',
  fileContent: 'This file seems to be damaged, or isn’t what its name says.',
  fileFailed: 'The file couldn’t be sent. Try again.',
  fileTooOften: 'Too many files in a short time. Wait a few minutes, then try again.',
  fileUploading: 'Wait until the file has been sent.',
  fileMissing: 'This file is no longer available. Remove it and choose it again.',
  tooManyFiles: 'Send {limit} or fewer.',
  choiceFull: 'This is full. Pick something else.',
  choiceGone: 'This is no longer available. Choose another one.',
  choiceChanged: 'This has changed since you opened the form. Check it, then send again.',
  placesLeft: 'Only {limit} left.',
  notEnoughPlaces: 'There aren’t enough places left for that many people.',
  amountTooSmall: 'The amount has to be at least {limit}.',
  amountTooLarge: 'The amount can be at most {limit}.',
  addressIncomplete: 'Enter the street, city and country.',
}

/** Without a locale it's written as the visitor's browser would, like the date in the field itself. */
function limitText(limit: AnswerError['limit'], locale?: string): string {
  const tag = localeTag(locale)
  if (typeof limit === 'number') return new Intl.NumberFormat(tag, { maximumFractionDigits: 20 }).format(limit)
  if (typeof limit === 'string' && /^\d{4}-\d\d-\d\d$/.test(limit) && !Number.isNaN(Date.parse(limit))) return new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(limit))
  const money = /^([A-Z]{3}) ([\d.]+)$/.exec(String(limit))
  if (money) return formatMoney(Number(money[2]), money[1]!, locale)
  return String(limit ?? '')
}

export const errorMessage = ({ code, limit }: AnswerError, messages: Record<string, string> = {}, locale?: string): string =>
  (messages[code] ?? defaultMessages[code]
    // A type the site itself put in the place of an extension's uses the site's own words.
    ?? messages[/^[^/]+\/([^/]+)$/.exec(code)?.[1] ?? ''] ?? defaultMessages.invalid!).replace('{limit}', () => limitText(limit, locale))
