import { describe, expect, it } from 'vitest'
import { isEmail, writeEmail, type EmailFollowUp } from '../../src/core/index.js'
import { cell } from '../../src/server/csv.js'
import { withoutAnswers } from '../../src/server/log.js'

it('takes real email addresses and nothing that hides more', () => {
  for (const good of ['ada@example.com', "o'hara+x@mail.example.co.uk", 'ü@bücher.de', 'a@xn--bcher-kva.xn--p1ai', 'नाम@उदाहरण.भारत']) expect(isEmail(good), good).toBe(true)
  for (const bad of ['a@evil.com/path', 'a@http://evil.com', 'a@b.com:80', 'a@b.com>', 'a@b.com,c@d.com', 'a@b.com;c@d.com', 'a@b..com', 'a@-b.com', 'a@b', 'a@b.com?x=1', 'http://evil.com/x@b.com', 'a@b．com']) expect(isEmail(bad), bad).toBe(false)
  const start = performance.now()
  isEmail(`a@${'a-'.repeat(120)}`)
  expect(performance.now() - start).toBeLessThan(50)
})

describe('an email to the visitor', () => {
  const followUp: EmailFollowUp = { id: 'f', type: 'email', to: { question: 'me' }, subject: 's', message: '{{x}}' }
  const written = (type: string, text: string, toVisitor = true, id = 'x') => writeEmail(followUp, [{ id, type, question: 'q', answer: text, text }], { toVisitor }).text
  it.each(['see evil.com', 'evil。com', 'evil．com/x', 'evil｡com', 'пример.рф', 'http://x', 'WWW.x', '10.0.0.1', '[::1]', 'e\u200bvil.\u200bcom', 'उदाहरण.भारत', 'xn--a.xn--p1ai', 'call me: a@evil.com'])('leaves out %j', (text) => {
    expect(written('longText', text)).toBe('…')
    expect(written('longText', text, false)).toBe(text)
  })
  it.each(['Dr. Smith', 'e.g. nuts', 'No nuts... please', '3.5', '+1 555.123.4567', '12.03.2026', 'Room 4: yes'])('keeps %j', (text) => expect(written('shortText', text)).toBe(text))
  it('shows the address it goes to, but no other', () => {
    expect(written('email', 'other@evil.com')).toBe('…')
    expect(writeEmail({ ...followUp, message: '{{me}}' }, [{ id: 'me', type: 'email', question: 'q', answer: '', text: 'ada@example.com' }], { toVisitor: true }).text).toBe('ada@example.com')
  })
})

it('writes cells no spreadsheet runs, however it splits them', () => {
  expect(cell('a;=cmd()')).toBe(`"a;'=cmd()"`)
  expect(cell('a\r\n=1+1')).toBe(`"a\r\n'=1+1"`)
  expect(cell('a\t @x')).toBe(`"a\t '@x"`)
  expect(cell(' ＝1+1')).toBe(" '＝1+1")
  for (const same of ['-4', '+1 (555) 123-4567', 'a = b', 'a-b', 'Nuts, milk']) expect(cell(same).replaceAll('"', '')).toBe(same)
})

it('keeps only the kind of error when answers are encrypted', () => {
  expect(withoutAnswers(Object.assign(new TypeError('ADA is wrong'), { code: 'EENVELOPE' }), ['Ada'], true)).toBe('TypeError (EENVELOPE)')
  expect(withoutAnswers('text', [], true)).toBe('unknown error')
})
