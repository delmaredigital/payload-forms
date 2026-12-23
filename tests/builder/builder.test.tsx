// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Builder, type BuilderProps, type SaveResult } from '../../src/builder/Builder.js'
import { TemplatePicker } from '../../src/builder/TemplatePicker.js'
import type { Draft } from '../../src/builder/useDraft.js'
import type { FormDefinition } from '../../src/core/index.js'
import { fontStacks } from '../../src/react/look.js'
import { templates } from '../../src/templates/index.js'

const definition: FormDefinition = {
  pages: [
    { id: 'p1', title: 'You', questions: [
      { id: 'pets', type: 'radio', label: 'Pets?', settings: { choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } },
      { id: 'which', type: 'shortText', label: 'Which pet?', required: true, showWhen: { match: 'all', conditions: [{ question: 'pets', operator: 'is', value: 'yes' }] } },
    ] },
    { id: 'p2', title: 'More', questions: [{ id: 'age', type: 'number', label: 'Age' }] },
  ],
}
const initial: Draft = { title: 'Pets', definition, acceptingResponses: true, closesAt: null, template: false }
const ok = async (): Promise<SaveResult> => ({ ok: true })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const outline = () => within(screen.getByRole('navigation', { name: 'Form outline' }))
let user = userEvent.setup()
beforeEach(() => { user = userEvent.setup(); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('CSS', { escape: (text: string) => text }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

function open(props: Partial<BuilderProps> = {}) {
  const save = vi.fn<BuilderProps['save']>(ok)
  const publish = vi.fn<BuilderProps['publish']>(ok)
  render(<Builder initial={initial} published={false} changed save={save} publish={publish} {...props} />)
  return { save: (props.save as typeof save) ?? save, publish: (props.publish as typeof publish) ?? publish }
}
const last = (save: ReturnType<typeof open>['save']) => save.mock.lastCall![0]

describe('Builder', () => {
  it('edits a question, saves by itself and undoes typing in one step', async () => {
    const { save } = open()
    await user.click(outline().getByText('Age'))
    const label = screen.getByRole('textbox', { name: 'Question' })
    await user.clear(label)
    await user.type(label, 'How old?')
    await user.click(screen.getByRole('checkbox', { name: 'Visitors must answer this' }))
    await waitFor(() => expect(last(save).definition.pages[1]!.questions[0]).toMatchObject({ label: 'How old?', required: true }), { timeout: 3000 })
    await screen.findByText('Saved')
    await user.click(button('Undo'))
    await user.click(button('Undo'))
    expect(outline().getByText('Age')).toBeTruthy()
    await user.click(button('Redo'))
    expect(outline().getByText('How old?')).toBeTruthy()
  })

  it('keeps the cursor with a new choice, also after a paste', async () => {
    open()
    await user.click(screen.getByRole('textbox', { name: 'Choice 1' }))
    await user.keyboard('{Enter}Maybe')
    expect(screen.getAllByRole('textbox', { name: /^Choice/ }).map((input) => (input as HTMLTextAreaElement).value)).toEqual(['Yes', 'Maybe', 'No'])
    await user.keyboard('{Enter}')
    await user.paste('One\n- Two\n\nThree')
    expect(screen.getAllByRole('textbox', { name: /^Choice/ }).map((input) => (input as HTMLTextAreaElement).value)).toEqual(['Yes', 'Maybe', 'One', 'Two', 'Three', 'No'])
  })

  it('opens at the top on a phone, and goes to the settings of what is chosen', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = function () { scrolled(this.className) }
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    open()
    expect(scrolled).not.toHaveBeenCalled()
    await user.click(outline().getByText('Age'))
    await waitFor(() => expect(scrolled.mock.calls).toEqual([[expect.stringContaining('pfb-panel')]]))
  })

  it('refuses a move that would break a rule, and says why', async () => {
    const { save } = open()
    await user.click(button('Move down'))
    expect(screen.getByText(/“Pets\?” has to stay before “Which pet\?”/)).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
  })

  it('builds a rule from menus', async () => {
    const { save } = open()
    await user.click(outline().getByText('Age'))
    await user.click(button('Only when…'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Question' }), 'Pets?')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Choice' }), 'No')
    expect(screen.getByText('This question shows when “Pets?” is “No”.')).toBeTruthy()
    await waitFor(() => expect(last(save).definition.pages[1]!.questions[0]!.showWhen).toEqual({ match: 'all', conditions: [{ question: 'pets', operator: 'is', value: 'no' }] }), { timeout: 3000 })
  })

  it('shows in Test what the rules do and what would be stored, and sends nothing', async () => {
    const { save, publish } = open()
    vi.stubGlobal('fetch', vi.fn())
    await user.click(button('Test'))
    const panel = within(screen.getByRole('complementary', { name: 'What’s happening' }))
    expect(panel.getByText('Hidden')).toBeTruthy()
    await user.click(screen.getByRole('radio', { name: 'Yes' }))
    await user.type(screen.getByRole('textbox', { name: /Which pet/ }), 'Cat')
    expect(panel.getByText('Shown')).toBeTruthy()
    expect(panel.getByText('Cat')).toBeTruthy()
    expect([save, publish, fetch].every((call) => vi.mocked(call).mock.calls.length === 0)).toBe(true)
  })

  it('lists what is wrong instead of publishing', async () => {
    const { publish } = open()
    await user.click(outline().getByText('Age'))
    await user.clear(screen.getByRole('textbox', { name: 'Question' }))
    await user.click(button('Publish'))
    expect(publish).not.toHaveBeenCalled()
    const problems = within(screen.getByRole('alert'))
    await user.click(problems.getByRole('button'))
    expect(screen.getByRole('heading', { name: 'Number' })).toBeTruthy()
  })

  it('saves what is waiting before it publishes', async () => {
    const calls: string[] = []
    open({ save: async () => { calls.push('save'); return { ok: true } }, publish: async (draft) => { calls.push(`publish ${draft.title}`); return { ok: true } } })
    await user.type(screen.getByRole('textbox', { name: 'Name of the form' }), '!')
    await user.click(button('Publish'))
    await screen.findByText('Your form is live.')
    expect(calls).toEqual(['save', 'publish Pets!'])
    expect((button('Published') as HTMLButtonElement).disabled).toBe(true)
  })

  it('saves what is typed while it publishes, and says that it isn’t live yet', async () => {
    const calls: string[] = []
    let finish = () => {}
    const { save } = open({ save: vi.fn(async (draft: Draft) => { calls.push(`save ${draft.title}`); return { ok: true } as const }), publish: async (draft) => { calls.push(`publish ${draft.title}`); await new Promise<void>((done) => { finish = done }); calls.push('live'); return { ok: true } } })
    const title = screen.getByRole('textbox', { name: 'Name of the form' })
    await user.click(button('Publish'))
    await waitFor(() => expect(calls).toEqual(['publish Pets']))
    await user.type(title, '!')
    // Long enough for the first save to be due.
    await new Promise((done) => setTimeout(done, 1100))
    expect(save).not.toHaveBeenCalled()
    finish()
    await waitFor(() => expect(calls).toEqual(['publish Pets', 'live', 'save Pets!']))
    expect((button('Publish changes') as HTMLButtonElement).disabled).toBe(false)
  })

  it('publishes what it checked, not what is typed while it saves, and one thing after the other', async () => {
    const calls: string[] = []
    let finish = () => {}
    open({
      published: true,
      save: async ({ title }) => { calls.push(`save ${title}`); if (calls.length === 1) await new Promise<void>((done) => { finish = done }); return { ok: true } },
      publish: async ({ title }) => { calls.push(`publish ${title}`); await new Promise((done) => setTimeout(done, 20)); calls.push('live'); return { ok: true } },
      unpublish: async () => { calls.push('offline'); return { ok: true } },
    })
    const title = screen.getByRole('textbox', { name: 'Name of the form' })
    await user.type(title, 'B')
    await user.click(button('Publish changes'))
    await waitFor(() => expect(calls).toEqual(['save PetsB']))
    await user.type(title, 'C')
    await user.click(within(document.querySelector<HTMLElement>('.pfb-bar')!).getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Take it offline' }))
    await user.click(within(document.querySelector('dialog')!).getByRole('button', { name: 'Take it offline', hidden: true }))
    finish()
    await waitFor(() => expect(calls.at(-1)).toBe('offline'))
    // What was typed later is saved again, because publishing replaced it.
    expect(calls).toEqual(['save PetsB', 'save PetsBC', 'publish PetsB', 'live', 'save PetsBC', 'offline'])
  })

  it('goes on saving after it published without anything to save', async () => {
    const { save } = open()
    await user.click(button('Publish'))
    await screen.findByText('Your form is live.')
    await user.type(screen.getByRole('textbox', { name: 'Name of the form' }), '!')
    await waitFor(() => expect(last(save).title).toBe('Pets!'), { timeout: 3000 })
  })

  it('stops saving when someone else changed the form', async () => {
    const save = vi.fn(async (): Promise<SaveResult> => ({ ok: false, conflict: true }))
    const { publish } = open({ save })
    await user.type(screen.getByRole('textbox', { name: 'Name of the form' }), '!')
    await screen.findByText(/Someone else changed this form/, undefined, { timeout: 3000 })
    await user.click(button('Publish'))
    expect(publish).not.toHaveBeenCalled()
  })

  it('applies a theme without losing how the form is shown', async () => {
    const { save } = open({ initial: { ...initial, definition: { ...definition, design: { background: '#ffffff', text: '#000000', accent: '#000000', display: 'question' } } } })
    await user.click(button('Design'))
    await user.click(button('Midnight'))
    await waitFor(() => expect(last(save).definition.design).toMatchObject({ display: 'question' }), { timeout: 3000 })
    expect(last(save).definition.design!.background).not.toBe('#ffffff')
  })

  it('writes each language on its own', async () => {
    const { save } = open({ locales: [{ code: 'en', label: 'English' }, { code: 'es', label: 'Spanish' }], defaultLocale: 'en' })
    await user.click(outline().getByText('Age'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language you’re editing' }), 'es')
    const label = screen.getByRole('textbox', { name: 'Question' }) as HTMLTextAreaElement
    expect([label.value, label.placeholder]).toEqual(['', 'Age'])
    await user.type(label, 'Edad')
    await waitFor(() => expect(last(save).definition.pages[1]!.questions[0]!.label).toEqual({ en: 'Age', es: 'Edad' }), { timeout: 3000 })
  })

  it('changes nothing when it is read only', async () => {
    const { save } = open({ readOnly: true })
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
    await user.type(screen.getByRole('textbox', { name: 'Question' }), 'x')
    await act(() => new Promise((done) => setTimeout(done, 1100)))
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['Build', 'Design', 'Test', 'Settings'])('has no accessibility problems in %s', async (mode) => {
    open()
    await user.click(button(mode))
    // Colors can't be measured here.
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
    expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`)).toEqual([])
  })
})

describe('TemplatePicker', () => {
  it('finds, filters and picks a template, the team’s own first', async () => {
    const onPick = vi.fn()
    render(<TemplatePicker templates={templates} own={[{ id: 4, name: 'Our intake', definition }]} onPick={onPick} fonts={fontStacks} />)
    const cards = () => screen.getAllByRole('button').map((card) => card.querySelector('b')!.textContent)
    expect(cards()).toEqual(['Our intake', ...templates.map(({ name }) => name)])
    await user.type(screen.getByRole('searchbox'), 'pottery nonsense')
    expect(screen.getByRole('status').textContent).toMatch(/No template matches/)
    await user.clear(screen.getByRole('searchbox'))
    await user.type(screen.getByRole('searchbox'), 'intake')
    await user.click(button(/Our intake/))
    expect(onPick).toHaveBeenCalledWith('Our intake', definition, undefined)
  })
})

it('lets a site name its own question type and offer its settings', async () => {
  const seatRow = { name: 'seatRow', kind: 'number' as const, settings: { rows: (value: unknown) => (Number.isInteger(value) ? undefined : 'must be a whole number') }, parse: (value: unknown) => ({ value: value as number }) }
  const { save } = open({
    questionTypes: [seatRow], components: { seatRow: ({ controlProps }) => <input {...controlProps} type="number" /> },
    typeOptions: { seatRow: { label: 'Seat row', settings: { rows: 20 }, Settings: ({ settings, onChange }) => <button type="button" onClick={() => onChange({ rows: settings.rows + 1 })}>{settings.rows} rows</button> } },
  })
  await user.click(outline().getByText('Which pet?'))
  await user.selectOptions(screen.getByRole('combobox', { name: 'Kind of question' }), 'Seat row')
  await user.click(button('20 rows'))
  await waitFor(() => expect(last(save).definition.pages[0]!.questions[1]).toMatchObject({ type: 'seatRow', settings: { rows: 21 } }), { timeout: 3000 })
  expect(screen.queryByText('seatRow')).toBeNull()
})
