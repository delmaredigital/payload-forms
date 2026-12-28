// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Insights } from '../../src/server/insights.js'

vi.mock('@payloadcms/ui', () => ({}))
const { InsightsView } = await import('../../src/admin/Insights.js')
const { createRequest } = await import('../../src/admin/request.js')

const question = (id: string, label: string, type = 'shortText', settings?: object, rest?: object) => ({ id, type, label, ...(settings && { settings }), ...rest })
const choices = (...labels: string[]) => ({ choices: labels.map((label) => ({ id: label.toLowerCase(), label })) })
const states = Array.from({ length: 14 }, (_, index) => `State ${index}`)
const versions = [
  { id: 12, number: 2, definition: { welcome: { title: 'Hi' }, pages: [
    { id: 'one', title: 'About you', questions: [question('name', 'Full name'), question('meal', 'Meal', 'radio', { choices: [{ id: 'soup', label: 'Hot soup' }, { id: 'stew', label: 'Stew' }] })] },
    { id: 'two', showWhen: { match: 'all', conditions: [] }, questions: [question('stars', 'How was it?', 'rating', { max: 5 }), question('age', 'Age', 'number', { integer: true })] },
    { id: 'three', questions: [question('ok', 'I agree', 'checkbox'), question('day', 'Day', 'date'), question('ill', 'Illness', 'shortText', undefined, { restricted: true }), question('state', 'State', 'dropdown', choices(...states)), question('fresh', 'New one')] },
  ] } },
  { id: 11, number: 1, definition: { pages: [{ id: 'one', questions: [question('meal', 'Lunch', 'radio', choices('Soup', 'Fish')), question('old', 'Old one'), question('gone', 'Gone')] }] } },
]
const insights: Insights = {
  from: '2026-11-23', partial: false,
  visits: { from: '2026-12-20', opened: 200, started: 100, sent: 50, deleted: 2, before: 30 },
  pages: { since: '2026-12-12', list: [{ id: 'welcome', reached: 200, stopped: 20 }, { id: 'one', reached: 180, stopped: 90, merged: true }, { id: 'two', reached: 0, stopped: 0 }] },
  answers: { total: 8210, read: 5000, unreadable: 1, questions: [
    { id: 'name', asked: 80, answered: 60 },
    { id: 'meal', asked: 80, answered: 80, picks: [['stew', 59], ['soup', 20], ['fish', 1]] },
    { id: 'stars', asked: 80, answered: 40, numbers: { average: 4.25, median: 4, low: 3, high: 5, bars: [{ from: 3, to: 3, count: 10 }, { from: 5, to: 5, count: 30 }] } },
    { id: 'age', asked: 80, answered: 12, numbers: { average: 31.5, median: 30, low: 18, high: 1200, bars: [{ from: 0, to: 200, count: 11 }, { from: 1000, to: 1200, count: 1 }] } },
    { id: 'ok', asked: 80, answered: 80, picks: [['false', 80]] },
    { id: 'day', asked: 80, answered: 2, dates: { first: '2026-01-01', last: '2026-02-01' } },
    { id: 'state', asked: 80, answered: 3, picks: [['state 13', 2], ['state 2', 1]] },
    { id: 'fresh', asked: 0, answered: 0 }, { id: 'old', asked: 30, answered: 30 }, { id: 'gone', asked: 30, answered: 0 },
  ] },
  withheld: { pages: ['three'], questions: ['ill'] },
}
const slugs = { forms: 'forms', versions: 'form-versions', responses: 'form-responses', deliveries: 'form-deliveries', files: 'form-files', locks: 'form-locks', places: 'form-places', counts: 'form-counts' }
let reply: (days: string) => Response | Promise<Response>
let user = userEvent.setup()
beforeEach(() => {
  user = userEvent.setup()
  reply = () => Response.json(insights)
  vi.stubGlobal('fetch', vi.fn(async (address: string) => {
    const url = new URL(address, 'http://x')
    return url.pathname === '/api/form-versions' ? Response.json({ docs: versions }) : reply(url.searchParams.get('days')!)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const show = () => render(<InsightsView form={3} slugs={slugs} request={createRequest('/api')} />)
const card = async (name: string) => within(await screen.findByRole('region', { name }))
const rows = async (name: string) => (await card(name)).getAllByRole('listitem').map((row) => row.textContent)
const problems = async () => (await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })).violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`)

describe('the insights of a form', () => {
  it('names choices from a collection as the newest response does', async () => {
    const own = [{ id: 13, number: 3, definition: { pages: [{ id: 'one', questions: [question('course', 'Course', 'radio', { choicesFrom: 'courses' })] }] } }]
    vi.stubGlobal('fetch', vi.fn(async (address: string) => Response.json(address.includes('form-versions') ? { docs: own } : { ...insights, withheld: { pages: [], questions: [] }, answers: { total: 3, read: 3, unreadable: 0, questions: [{ id: 'course', asked: 3, answered: 3, picks: [['7', 2], ['8', 1]], labels: { 7: { en: 'Pottery' }, 8: 'Cooking' } }] } })))
    show()
    expect((await rows('Course')).map((row) => row!.replace(/\d.*/, ''))).toEqual(['Pottery', 'Cooking'])
  })

  it('says in words how many opened, started and sent it, and what isn’t counted', async () => {
    show()
    expect(await rows('Visits')).toEqual(['Opened200', 'Started100 · 50%', 'Sent50 · 25%'])
    expect(screen.getByText(/Visits are counted since Dec 20, 2026\. 30 responses from before are only in the answers below\./)).toBeTruthy()
    expect(screen.getByText('2 more responses were sent and deleted since. They aren’t counted here.')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Since Nov 23, 2026')
  })

  it('says where people stop', async () => {
    show()
    expect(await rows('Where people stop')).toEqual(['Welcome page20 of 200 · 10%', 'Page 1: About you90 of 180 · 50%Most people stop here. Includes restricted pages further on.', 'Page 2Nobody got hereOnly shown for some answers.', 'Page 3RestrictedWho gets here depends on a restricted answer.'])
    expect(screen.getByText(/The form got other pages on Dec 12, 2026/)).toBeTruthy()
  })

  it('adds up each question in the newest words', async () => {
    show()
    expect(await rows('Meal')).toEqual(['Hot soup20 · 25%', 'Stew59 · 74%', 'Fish (removed)1 · 1%'])
    expect((await rows('Answered'))[0]).toBe('Full name60 of 80 · 75%')
    expect(await rows('How was it?')).toEqual(['10 · 0%', '20 · 0%', '310 · 25%', '40 · 0%', '530 · 75%'])
    expect((await card('How was it?')).getByText('4.25 of 5')).toBeTruthy()
    expect(await rows('Age')).toEqual(['0 to 19911 · 92%', '1,000 to 1,1991 · 8%'])
    expect(await rows('I agree')).toEqual(['Checked0 · 0%', 'Not checked80 · 100%'])
    expect((await card('Day')).getByText('Feb 1, 2026')).toBeTruthy()
    expect((await card('Illness')).getByText('Restricted. You can’t see what people answered.')).toBeTruthy()
    expect((await card('New one')).getByText('No responses to this question yet.')).toBeTruthy()
    expect((await rows('Answered')).some((text) => text!.startsWith('Old one (removed)'))).toBe(true)
    expect(screen.queryByText(/Gone/)).toBeNull()
    expect(screen.getByText('From the newest 5,000 of 8,210 responses. 1 response can’t be read with the current key.')).toBeTruthy()
  })

  it('shows the top of a long list first', async () => {
    show()
    expect(await rows('State')).toHaveLength(10)
    expect((await rows('State')).slice(0, 2)).toEqual(['State 132 · 67%', 'State 21 · 33%'])
    await user.click(screen.getByRole('button', { name: 'Show all 14' }))
    expect(await rows('State')).toHaveLength(14)
  })

  it('has no accessibility problems', async () => {
    show()
    await screen.findByRole('region', { name: 'Visits' })
    expect(await problems()).toEqual([])
  })

  it('keeps the newest choice when an older answer comes late', async () => {
    show()
    await rows('Visits')
    let late!: (response: Response) => void
    reply = (days) => (days === '7' ? new Promise((done) => { late = done }) : Response.json({ ...insights, visits: { ...insights.visits, opened: 999 } }))
    await user.click(screen.getByRole('button', { name: '7 days' }))
    await user.click(screen.getByRole('button', { name: '90 days' }))
    await screen.findByText('999')
    late(Response.json(insights))
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.getByText('999')).toBeTruthy()
  })

  it('says what to do when there is nothing, and when it didn’t load', async () => {
    const none: Insights = { ...insights, visits: { from: null, opened: 0, started: 0, sent: 0, deleted: 0, before: 0 }, answers: { total: 0, read: 0, unreadable: 0, questions: [] } }
    reply = () => Response.json(none)
    show()
    expect(await screen.findByText('Nobody opened the form in this time')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '12 months' }))
    expect(await screen.findByText('No visits yet')).toBeTruthy()
    expect(await problems()).toEqual([])
    reply = () => Response.json({}, { status: 500 })
    await user.click(screen.getByRole('button', { name: '7 days' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The insights couldn’t be loaded. Try again.')
    reply = () => Response.json(insights)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await rows('Visits')).toHaveLength(3)
  })
})
