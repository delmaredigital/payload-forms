import { createServer, type Server } from 'node:http'
import { createHmac } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRecord, runFormTasks, webhook, type FollowUp, type FormAction, type FormDefinition } from '../../src/index.js'
import { newId } from '../../src/server/ids.js'
import { createSite, definition, key, transactions, type Site } from './fixture.js'

const seenByHook: { headers: Record<string, any>; body: string }[] = []
let answerWith = 200
let server: Server
let site: Site
let run = vi.fn<FormAction['run']>()
const mail = vi.fn()
const secret = `whsec_${Buffer.from('a-test-secret').toString('base64')}`

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk }).on('end', () => { seenByHook.push({ headers: req.headers, body }); res.writeHead(answerWith, answerWith === 302 ? { location: 'http://127.0.0.1:1/' } : {}).end('x') })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  site = await createSite({
    submissions: { rateLimit: false },
    followUps: { from: 'forms@example.com', actions: [
      webhook({ name: 'crm', label: 'Send to the CRM', url: `http://127.0.0.1:${port}/in`, secret }),
      createRecord({ name: 'customer', label: 'Add a customer', collection: 'customers', fields: [{ name: 'email', label: 'Email', required: true }], data: (inputs) => ({ ...inputs, password: 'made-up-password' }), deliveryField: 'delivery' }),
      { name: 'custom', label: 'Custom', inputs: [{ name: 'diet', label: 'Diet' }], run: (args) => run(args) },
      { name: 'inside', label: 'Inside', transaction: true, run: (args) => run(args) },
    ] },
  })
  site.payload.sendEmail = mail
  return () => new Promise((done) => server.close(done))
}, 30_000)
afterEach(() => { mail.mockReset(); run = vi.fn(); seenByHook.length = 0; answerWith = 200; vi.useRealTimers() })

const email = (more: Partial<Extract<FollowUp, { type: 'email' }>> = {}): FollowUp => ({ id: 'mail', type: 'email', to: { addresses: ['team@example.com'] }, subject: 'New: {{email}}', message: 'Hello **team**\n\n{{answers}}', ...more })
const action = (name: string, more: Partial<FollowUp> = {}) => ({ id: name, type: 'action', action: name, ...more }) as FollowUp
const deliveries = async (form: number | string) => (await site.payload.find({ collection: 'form-deliveries', where: { form: { equals: form } }, sort: 'id', depth: 0, overrideAccess: true } as never)).docs as any[]
const send = async (followUps: FollowUp[], answers: Record<string, unknown> = { email: 'ada@example.com', diet: 'other', detail: 'Nuts' }, more = {}) => {
  const { id } = await site.createForm({ followUps, ...more })
  expect(await site.submit(id, { answers })).toMatchObject({ status: 200, body: { ok: true } })
  return id
}
const later = (minutes: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 })

describe('emails', () => {
  it('doesn’t say that an email went out on a site without an email adapter', async () => {
    const other = await createSite({ submissions: { rateLimit: false } })
    const { id } = await other.createForm({ followUps: [email()] })
    await other.submit(id, { answers: { email: 'ada@example.com', diet: 'none' } })
    const [found] = (await other.payload.find({ collection: 'form-deliveries', where: { form: { equals: id } }, overrideAccess: true } as never)).docs as any[]
    expect(found).toMatchObject({ status: 'waiting', attempts: 1, error: expect.stringContaining('Add an email adapter') })
    // Next.js can load this package more than once, for example for a cron route.
    vi.resetModules()
    later(10)
    const { runFormTasks: another } = await import('../../src/index.js')
    expect(await another(other.payload)).toMatchObject({ sent: 0 })
    // It goes out once there is one.
    other.payload.sendEmail = mail
    later(120)
    expect(await runFormTasks(other.payload)).toMatchObject({ sent: 1 })
    expect(mail).toHaveBeenCalledOnce()
  })

  it('sends the team every answer, as plain text whatever the visitor typed', async () => {
    const id = await send([email({ replyTo: 'email' })], { email: 'ada@example.com', diet: 'other', detail: '<img src=x> [a](https://evil.example) **b** {{email}}' })
    expect(mail).toHaveBeenCalledOnce()
    const sent = mail.mock.calls[0]![0]
    expect(sent).toMatchObject({ to: ['team@example.com'], replyTo: 'ada@example.com', from: 'forms@example.com', subject: 'New: ada@example.com' })
    expect(sent.html).toContain('<strong>team</strong>')
    expect(sent.html).toContain('&#60;img src=x&#62; [a](https://evil.example) **b** {{email}}')
    expect(sent.html).not.toMatch(/<img|href="https:\/\/evil/)
    expect(sent.text).toContain('Diet\nOther')
    expect(await deliveries(id)).toMatchObject([{ status: 'sent', attempts: 1 }])
  })

  it('sends the visitor no link that a visitor typed, and leaves the site’s own link alone', async () => {
    await send([email({ to: { question: 'email' }, subject: 'Thanks {{detail}}', message: 'You wrote {{detail}} to {{email}}. [Our site](https://example.com)' })], { email: 'victim@example.com', diet: 'other', detail: 'Win at www.evil.example' })
    const sent = mail.mock.calls[0]![0]
    expect(sent.to).toBe('victim@example.com')
    expect(sent.subject).toBe('Thanks …')
    expect(sent.html).toContain('You wrote … to victim@example.com. <a href="https://example.com">Our site</a>')
  })

  it('writes no answers into the log or the error it keeps', async () => {
    const log = vi.spyOn(site.payload.logger, 'error').mockImplementation(() => {})
    mail.mockRejectedValueOnce(new Error('550 mailbox <victim@example.com> unavailable, said "A private matter"'))
    const id = await send([email()], { email: 'victim@example.com', diet: 'other', detail: 'A private matter' })
    expect((await deliveries(id))[0].error).toBe('Error: 550 mailbox <…> unavailable, said "…"')
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/victim|private matter/)
    log.mockRestore()
  })

  it('follows its rule', async () => {
    const when = { match: 'all' as const, conditions: [{ question: 'diet', operator: 'is' as const, value: 'other' }] }
    const id = await send([email({ when })], { email: 'ada@example.com', diet: 'none' })
    expect(mail).not.toHaveBeenCalled()
    expect(await deliveries(id)).toEqual([])
  })
})

describe('yes and no in emails', () => {
  /** In a language the form doesn't have, databases disagree about which text comes first. */
  const asked = (oneLanguage: boolean): FormDefinition => ({ pages: [{ id: 'p1', questions: [
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'news', type: 'checkbox', label: oneLanguage ? 'News?' : { en: 'News?', de: 'Neuigkeiten?' } }, { id: 'lunch', type: 'checkbox', label: oneLanguage ? 'Lunch?' : { en: 'Lunch?', de: 'Mittagessen?' } },
  ] }] })
  const answers = { email: 'ada@example.com', news: true, lunch: false }
  const sendIn = async (locale: string | undefined, followUps: FollowUp[], oneLanguage = false) => {
    const { id } = await site.createForm({ definition: asked(oneLanguage), followUps })
    expect(await site.submit(id, { answers, ...(locale && { locale }) })).toMatchObject({ status: 200, body: { ok: true } })
  }

  it.each([['de', 'Neuigkeiten?\nJa\n\nMittagessen?\nNein'], ['de_AT', 'Neuigkeiten?\nJa\n\nMittagessen?\nNein'], ['en-GB', 'News?\nYes\n\nLunch?\nNo'], ['sv', 'News?\nYes\n\nLunch?\nNo', true], [undefined, 'News?\nYes\n\nLunch?\nNo', true]])('are in the language of the answers around them: %s', async (locale, list, oneLanguage = false) => {
    await sendIn(locale, [email(), email({ id: 'visitor', to: { question: 'email' } })], oneLanguage)
    // Also in the one for the team.
    expect(mail).toHaveBeenCalledTimes(2)
    for (const [{ text }] of mail.mock.calls) expect(text).toContain(list)
  })

  it('stay as they are for actions and webhooks, which may compare them', async () => {
    await sendIn('de', [action('crm'), action('custom', { inputs: { diet: 'news' } } as never)])
    expect(JSON.parse(seenByHook[0]!.body).data.response.questions.slice(1)).toMatchObject([{ question: 'Neuigkeiten?', answer: true, text: 'Yes' }, { answer: false, text: 'No' }])
    expect(run.mock.calls[0]![0]).toMatchObject({ inputs: { diet: true }, sources: { diet: { text: 'Yes' } } })
  })
})

describe('actions', () => {
  it('signs webhooks and names the visitor’s own words', async () => {
    await send([action('crm')])
    const [{ headers, body }] = seenByHook as [typeof seenByHook[0]]
    const signature = createHmac('sha256', 'a-test-secret').update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`).digest('base64')
    expect(headers['webhook-signature']).toBe(`v1,${signature}`)
    expect(JSON.parse(body).data.response.questions[1]).toMatchObject({ id: 'diet', question: 'Diet', answer: 'other', text: 'Other' })
  })

  it('makes a record from the connected answers and links it', async () => {
    const id = await send([action('customer', { inputs: { email: 'email', role: 'detail' } } as never)], { email: 'new@example.com' })
    const [delivery] = await deliveries(id)
    expect(delivery).toMatchObject({ status: 'sent', record: { collection: 'customers' } })
    expect(await site.payload.findByID({ collection: 'customers', id: delivery.record.id, overrideAccess: true } as never)).toMatchObject({ email: 'new@example.com' })
  })

  it('gives choices as text', async () => {
    await send([action('custom', { inputs: { diet: 'diet' } } as never)])
    expect(run.mock.calls[0]![0]).toMatchObject({ inputs: { diet: 'Other' }, sources: { diet: { id: 'diet', text: 'Other' } }, delivery: { attempt: 1 }, response: { answers: { diet: 'other' } } })
  })

  it('counts a try someone asked for, so an action can tell it is not the first', async () => {
    run.mockRejectedValueOnce(new Error('down'))
    const id = await send([action('custom')])
    const [delivery] = await deliveries(id)
    expect((await site.request('POST', `/form-responses/${delivery.response}/follow-ups/${delivery.id}/retry`, undefined, { as: site.tokens.editor })).status).toBe(200)
    expect(run.mock.calls.map(([args]) => args.delivery.attempt).slice(-2)).toEqual([1, 2])
  })

  it.each([500, 302])('tries again after status %i, with the same id, and in the end gives up', async (status) => {
    answerWith = status
    const id = await send([action('crm')])
    expect(await deliveries(id)).toMatchObject([{ status: 'waiting', attempts: 1, error: expect.any(String) }])
    // Not before it is due.
    expect(await runFormTasks(site.payload)).toMatchObject({ sent: 0, failed: 0 })
    for (const minutes of [2, 6, 31, 121]) { later(minutes); await runFormTasks(site.payload) }
    expect(await deliveries(id)).toMatchObject([{ status: 'waiting', attempts: 5 }])
    later(721)
    await runFormTasks(site.payload)
    expect(await deliveries(id)).toMatchObject([{ status: 'failed', attempts: 6, nextAttemptAt: null }])
    expect(new Set(seenByHook.map(({ headers }) => headers['webhook-id'])).size).toBe(1)
    vi.useRealTimers()

    answerWith = 200
    const response = (await deliveries(id))[0].response
    const path = `/form-responses/${response}/follow-ups/${(await deliveries(id))[0].id}/retry`
    expect((await site.request('POST', path)).status).toBe(404)
    expect((await site.request('POST', path, undefined, { as: site.tokens.customer })).status).toBe(404)
    expect((await site.request('POST', path.replace(String(response), 'nope'), undefined, { as: site.tokens.editor })).status).toBe(404)
    expect(await site.request('POST', path, undefined, { as: site.tokens.editor })).toMatchObject({ status: 200, body: { status: 'sent' } })
    // Pressing it twice sends nothing twice.
    seenByHook.length = 0
    expect(await site.request('POST', path, undefined, { as: site.tokens.editor })).toMatchObject({ body: { status: 'sent' } })
    expect(seenByHook).toEqual([])
  })

  it('answers the visitor even when a follow-up hangs or breaks', async () => {
    run = vi.fn(() => new Promise(() => {}))
    const start = Date.now()
    const id = await send([action('custom'), email()])
    expect(Date.now() - start).toBeLessThan(7000)
    expect((await deliveries(id)).map(({ status }) => status)).toEqual(['sending', 'waiting'])
    // Nobody else may take over while it could still be running.
    expect(await runFormTasks(site.payload)).toMatchObject({ sent: 0 })
    run = vi.fn(async () => {})
    later(11)
    await runFormTasks(site.payload)
    expect((await deliveries(id)).map(({ status }) => status)).toEqual(['sent', 'sent'])
  }, 15_000)
})

describe('several servers', () => {
  it('do a follow-up once when they find it at the same time', async () => {
    run = vi.fn(async () => { throw new Error('busy') })
    const id = await send([action('custom')])
    run = vi.fn(async () => { await new Promise((done) => setTimeout(done, 30)) })
    const [{ id: delivery, response }] = await deliveries(id)
    vi.useRealTimers()
    const retry = () => site.request('POST', `/form-responses/${response}/follow-ups/${delivery}/retry`, undefined, { as: site.tokens.editor })
    await Promise.all([retry(), retry(), retry()])
    expect(run).toHaveBeenCalledOnce()
    expect(await deliveries(id)).toMatchObject([{ status: 'sent' }])
  })

  it.each([false, true])('take over what another one does not finish, and keep their result (first one fails: %s)', async (fails) => {
    let resume = () => {}
    run = vi.fn(async ({ delivery }) => {
      if (delivery.attempt === 1) {
        await new Promise<void>((done) => { resume = done })
        if (fails) throw new Error('too late')
      }
      return { record: { collection: 'customers', id: delivery.attempt } }
    })
    const { id } = await site.createForm({ followUps: [action('custom')] })
    const first = site.submit(id, { answers: { email: 'ada@example.com' } })
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce(), 10_000)
    later(5)
    await runFormTasks(site.payload)
    expect(run).toHaveBeenCalledOnce()
    vi.useRealTimers()
    later(11)
    await runFormTasks(site.payload)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[0]![0].delivery.id).toBe(run.mock.calls[1]![0].delivery.id)
    vi.useRealTimers()
    resume()
    await first
    expect(await deliveries(id)).toMatchObject([{ status: 'sent', attempts: 2, record: { id: 2 } }])
  }, 15_000)

  it.runIf(transactions)('wait for the end of a transaction before they take over', async () => {
    let resume = () => {}
    run = vi.fn(async () => { await new Promise<void>((done) => { resume = done }); return { record: { collection: 'customers', id: 1 } } })
    const { id } = await site.createForm({ followUps: [action('inside')] })
    const first = site.submit(id, { answers: { email: 'ada@example.com' } })
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce(), 10_000)
    later(11)
    const second = runFormTasks(site.payload)
    await new Promise((done) => setTimeout(done, 300))
    resume()
    await Promise.all([first, second])
    expect(run).toHaveBeenCalledOnce()
    expect(await deliveries(id)).toMatchObject([{ status: 'sent', attempts: 1 }])
  }, 15_000)

  it.runIf(transactions)('are not run again when only the end of the transaction got lost', async () => {
    const real = site.payload.db.commitTransaction
    let lost = false
    run = vi.fn(async () => {
      site.payload.db.commitTransaction = async (id) => { await real.call(site.payload.db, id); if (!lost) { lost = true; throw new Error('connection lost') } }
      return { record: { collection: 'customers', id: 1 } }
    })
    const id = await send([action('inside')])
    site.payload.db.commitTransaction = real
    expect(lost).toBe(true)
    later(20)
    await runFormTasks(site.payload)
    expect(run).toHaveBeenCalledOnce()
    expect(await deliveries(id)).toMatchObject([{ status: 'sent', error: null }])
  })

  it('give up on what never gets to its end', async () => {
    const id = await send([])
    const response = (await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never)).docs[0]!.id
    await site.payload.create({ collection: 'form-deliveries', data: { id: newId(), form: id, response, followUp: action('custom'), status: 'sending', attempts: 6, tries: 6, nextAttemptAt: new Date(0).toISOString() }, overrideAccess: true } as never)
    await runFormTasks(site.payload)
    expect(run).not.toHaveBeenCalled()
    expect(await deliveries(id)).toMatchObject([{ status: 'failed', error: 'It stopped halfway every time.' }])
  })
})

describe('when the database fails halfway', () => {
  it('does not make the same record twice', async () => {
    const real = site.payload.db.updateOne
    let failed = false
    const spy = vi.spyOn(site.payload.db, 'updateOne').mockImplementation(((args: any) => {
      if (!failed && args.data?.status === 'sent') { failed = true; throw new Error('connection lost') }
      return real.call(site.payload.db, args)
    }) as never)
    const id = await send([action('customer', { inputs: { email: 'email' } } as never)], { email: 'once@example.com' })
    spy.mockRestore()
    expect(failed).toBe(true)
    expect(await deliveries(id)).toMatchObject([{ status: 'waiting' }])
    later(2)
    await runFormTasks(site.payload)
    expect(await deliveries(id)).toMatchObject([{ status: 'sent', record: { collection: 'customers' } }])
    expect((await site.payload.count({ collection: 'customers', where: { email: { equals: 'once@example.com' } }, overrideAccess: true } as never)).totalDocs).toBe(1)
  })

  const stored = async (id: unknown) => (await site.payload.count({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never)).totalDocs
  it('completes an accepted response later when its follow-ups could not be written down', async () => {
    const real = site.payload.create
    let failed = false
    const spy = vi.spyOn(site.payload, 'create').mockImplementation(((args: any) => {
      if (!failed && args.collection === 'form-deliveries') { failed = true; throw new Error('connection lost') }
      return real.call(site.payload, args)
    }) as never)
    const { id } = await site.createForm({ followUps: [email()] })
    const body = { key: key(), answers: { email: 'ada@example.com' } }
    // It is stored, so the visitor must not send it twice.
    expect((await site.submit(id, body)).status).toBe(200)
    spy.mockRestore()
    expect(await stored(id)).toBe(1)
    later(3)
    await runFormTasks(site.payload, { limit: 1 })
    expect(await stored(id)).toBe(1)
    expect(await deliveries(id)).toMatchObject([{ status: 'sent' }])
    expect(mail).toHaveBeenCalledOnce()
  })

  /** What happens to the first write that gives a response this state. It is `free` before it is `accepted`: see `StartedResponse`. */
  async function whileAccepting(what: (write: () => Promise<unknown>) => Promise<unknown>, act: () => Promise<unknown>, state = 'free') {
    const real = site.payload.db.updateOne
    let done = false
    const spy = vi.spyOn(site.payload.db, 'updateOne').mockImplementation(((args: any) => {
      const write = () => real.call(site.payload.db, args)
      if (done || args.data.state !== state) return write()
      done = true
      return what(write)
    }) as never)
    try { await act() } finally { spy.mockRestore() }
    expect(done).toBe(true)
  }

  it('leaves nothing behind of a response that was not accepted', async () => {
    const { id } = await site.createForm({ followUps: [email()] })
    await whileAccepting(async () => { throw new Error('connection lost') }, async () => {
      expect((await site.submit(id, { answers: { email: 'wrong@example.com' } })).status).toBe(503)
    })
    expect(await stored(id)).toBe(0)
    // The visitor corrects something and sends it again.
    expect((await site.submit(id, { answers: { email: 'right@example.com' } })).status).toBe(200)
    later(30)
    await runFormTasks(site.payload)
    expect(await stored(id)).toBe(1)
    expect(mail).toHaveBeenCalledOnce()
  })

  it('never takes back what was accepted, also when only the answer of the database got lost', async () => {
    const { id } = await site.createForm({ followUps: [email()] })
    await whileAccepting(async (write) => { await write(); throw new Error('connection lost') }, async () => {
      expect((await site.submit(id, { answers: { email: 'ada@example.com' } })).status).toBe(transactions ? 503 : 200)
    })
    expect(await stored(id)).toBe(transactions ? 0 : 1)
    expect(mail).toHaveBeenCalledTimes(transactions ? 0 : 1)
  })

  it.each([false, true])('goes on by itself once a response is stored, when accepting it fails (written: %s)', async (written) => {
    const { id } = await site.createForm({ followUps: [email()] })
    await whileAccepting(async (write) => { if (written) await write(); throw new Error('connection lost') }, async () => {
      expect((await site.submit(id, { answers: { email: 'ada@example.com' } })).status).toBe(200)
    }, 'accepted')
    expect(await stored(id)).toBe(1)
    expect(mail).toHaveBeenCalledOnce()
  })

  it('confirms two copies that arrive together, and does everything once', async () => {
    const { id } = await site.createForm({ followUps: [email()] })
    const body = { key: key(), answers: { email: 'ada@example.com' } }
    const replies = await Promise.all([site.submit(id, body), site.submit(id, body), site.submit(id, body)])
    expect(replies.map(({ body }) => body)).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(await stored(id)).toBe(1)
    expect(mail).toHaveBeenCalledOnce()
  })

  /** What a server leaves behind when it stops halfway. */
  async function leave(form: unknown, state: string, more = {}) {
    const version = (await site.payload.find({ collection: 'form-versions', where: { form: { equals: form } }, overrideAccess: true } as never)).docs[0]!.id
    const now = new Date().toISOString()
    const data = { id: newId(), form, version, status: 'new', key: key(), answers: { email: `${state}@example.com` }, state, todo: { files: [], followUps: [{ id: newId(), followUp: email({ subject: state }) }] }, createdAt: now, updatedAt: now, ...more }
    await site.payload.db.create({ collection: 'form-responses', data } as never)
    return data.id
  }

  it('confirms a repeated request when only the answer of the database got lost', async () => {
    const { id } = await site.createForm()
    const same = key()
    await leave(id, 'open', { key: same })
    await whileAccepting(async (write) => { await write(); throw new Error('connection lost') }, async () => {
      expect((await site.submit(id, { key: same, answers: { email: 'open@example.com' } })).body).toEqual({ ok: true })
    })
    expect(mail).toHaveBeenCalledOnce()
  })

  it('shows staff only what was accepted', async () => {
    const { id } = await site.createForm()
    const as = { as: site.tokens.editor }
    const ids: Record<string, string> = {}
    for (const state of ['open', 'cancelled', 'accepted']) ids[state] = await leave(id, state)
    const list = await site.request('GET', `/form-responses?where[form][equals]=${id}`, undefined, as)
    expect(list.body.docs.map((doc: { id: string }) => doc.id)).toEqual([ids.accepted])
    const csv = await (await site.send('GET', `/forms/${id}/export`, undefined, as)).text()
    expect(csv).toContain(ids.accepted)
    expect(csv).not.toContain(ids.open)
    expect((await site.request('PATCH', `/form-responses/${ids.open}`, { status: 'done' }, as)).status).not.toBe(200)
    expect((await site.request('DELETE', `/form-responses/${ids.open}`, undefined, as)).status).not.toBe(200)
    expect((await site.request('PATCH', `/form-responses/${ids.accepted}`, { status: 'done' }, as)).status).toBe(200)
    await site.payload.delete({ collection: 'form-responses', where: { form: { equals: id } }, overrideAccess: true } as never)
  })

  it('settles what a crashed server left behind', async () => {
    const { id } = await site.createForm()
    for (const state of ['open', 'cancelled', 'accepted']) await leave(id, state)
    await runFormTasks(site.payload)
    expect(await stored(id)).toBe(3)
    later(3)
    // Counted like every other follow-up.
    expect(await runFormTasks(site.payload)).toMatchObject({ sent: 1 })
    expect(await stored(id)).toBe(2)
    later(8)
    await runFormTasks(site.payload)
    expect(await stored(id)).toBe(1)
    expect(mail.mock.calls.map(([{ subject }]) => subject)).toEqual(['accepted'])
  })

  it('refuses other answers with a key that was already used', async () => {
    const { id } = await site.createForm()
    const same = key()
    expect((await site.submit(id, { key: same, answers: { email: 'a@example.com' } })).body).toEqual({ ok: true })
    expect(await site.submit(id, { key: same, answers: { email: 'b@example.com' } })).toMatchObject({ status: 409, body: { error: 'keyUsed' } })
  })

  it('does not show which responses have the same answers', async () => {
    const { id } = await site.createForm()
    for (let i = 0; i < 2; i++) expect((await site.submit(id, { answers: { email: 'a@example.com' } })).body).toEqual({ ok: true })
    const { docs } = await site.payload.find({ collection: 'form-responses', where: { form: { equals: id } }, showHiddenFields: true, overrideAccess: true } as never)
    const digests = docs.map((doc) => (doc as unknown as { digest: string }).digest)
    expect(digests[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set(digests).size).toBe(2)
  })

  it('gives every response, follow-up and file an id that sorts by time and is never used again', async () => {
    const ids = Array.from({ length: 5000 }, newId)
    expect([...ids].sort()).toEqual(ids)
    expect(new Set(ids).size).toBe(5000)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const id = await send([email()])
    const [{ id: delivery, response }] = await deliveries(id)
    expect([delivery, response].every((id) => /^[0-9a-f-]{36}$/.test(id))).toBe(true)
  })

  it('makes a new record for a new response, also after the first one was deleted', async () => {
    const customers = async () => (await site.payload.count({ collection: 'customers', overrideAccess: true } as never)).totalDocs
    const before = await customers()
    for (const name of ['first', 'second']) {
      const id = await send([action('customer', { inputs: { email: 'email' } } as never)], { email: `${name}-${before}@example.com` })
      const [{ response }] = await deliveries(id)
      await site.payload.delete({ collection: 'form-responses', id: response, overrideAccess: true } as never)
    }
    expect(await customers()).toBe(before + 2)
  })

  it.runIf(transactions)('needs only one connection', async () => {
    const small = await createSite({ submissions: { rateLimit: false }, followUps: { actions: [createRecord({ name: 'customer', label: 'x', collection: 'customers', fields: [{ name: 'email', label: 'Email' }], data: (inputs) => ({ ...inputs, password: 'made-up-password' }) })] } }, { connections: 1 })
    const { id } = await small.createForm({ followUps: [action('customer', { inputs: { email: 'email' } } as never)] })
    expect((await small.submit(id, { answers: { email: 'new@example.com' } })).body).toEqual({ ok: true })
    expect((await small.payload.find({ collection: 'form-deliveries', overrideAccess: true } as never)).docs).toMatchObject([{ status: 'sent' }])
  }, 20_000)
})

describe('publishing', () => {
  it('does for a response what was published with the version it was sent to', async () => {
    const { id } = await site.createForm({ followUps: [email({ subject: 'Old' })] })
    const next = structuredClone(definition)
    next.pages[0]!.questions[0]!.label = 'Your email'
    await site.payload.update({ collection: 'forms', id, data: { definition: next, followUps: [email({ subject: 'New' })], _status: 'published' }, overrideAccess: true } as never)
    // Not published, so it doesn't count.
    await site.payload.update({ collection: 'forms', id, draft: true, data: { followUps: [email({ subject: 'Draft' })], _status: 'draft' }, overrideAccess: true } as never)
    for (const version of [1, 2]) expect((await site.submit(id, { version, answers: { email: 'ada@example.com' } })).body).toEqual({ ok: true })
    expect(mail.mock.calls.map(([{ subject }]) => subject)).toEqual(['Old', 'New'])
    // The questions stayed the same, so this is the same version with other follow-ups.
    await site.payload.update({ collection: 'forms', id, data: { definition: next, followUps: [email({ subject: 'Newer' })], _status: 'published' }, overrideAccess: true } as never)
    await site.submit(id, { version: 2, answers: { email: 'ada@example.com' } })
    expect(mail.mock.lastCall![0].subject).toBe('Newer')
  })

  it('refuses texts that aren’t texts in any language', async () => {
    const { id } = await site.createForm()
    const result = await site.request('PATCH', `/forms/${id}`, { followUps: [email({ subject: { en: 'Hello', de: 4 } as never })], _status: 'published' }, { as: site.tokens.editor })
    expect([result.status, JSON.stringify(result.body)]).toEqual([400, expect.stringContaining('the subject')])
  })

  it('refuses follow-ups that can’t work, and never shows them to visitors', async () => {
    const { id } = await site.createForm()
    const patch = (followUps: unknown, _status = 'published') => site.request('PATCH', `/forms/${id}${_status === 'draft' ? '?draft=true' : ''}`, { followUps, _status }, { as: site.tokens.editor })
    for (const [bad, reason] of [
      [[email({ to: { addresses: ['nope'] } })], 'is not an email address'], [[email({ to: { question: 'diet' } })], 'asks for the email address'],
      [[email({ message: '{{gone}}' })], 'no longer in the form'], [[action('unknown')], 'no longer offers'], [[action('customer')], 'choose the question for “Email”'],
      [[{ type: 'email' }], 'broken'], ['x', 'must be a list'], [[email({ when: { match: 'all', conditions: [{ question: 'gone', operator: 'is', value: 'x' }] } })], 'its rule'],
      [[email(), email()], 'broken'], [[null, 3, { id: 'a', type: 'email', to: null, subject: 4, message: [] }], 'broken'],
    ] as const) {
      const result = await patch(bad)
      expect([result.status, JSON.stringify(result.body)]).toEqual([400, expect.stringContaining(reason)])
    }
    expect((await patch([email({ subject: '' })], 'draft')).status).toBe(200)
    expect((await patch([email()])).status).toBe(200)
    expect(JSON.stringify((await site.request('GET', `/forms/${id}/live`)).body)).not.toContain('team@example.com')
  })
})

describe('the inbox', () => {
  const editor = { get as() { return site.tokens.editor } }
  it('lets staff set the status and a note, and nothing else', async () => {
    const form = await send([])
    const { body } = await site.request('GET', `/form-responses?where[form][equals]=${form}&where[search][like]=NUTS`, undefined, editor)
    expect(body.docs).toMatchObject([{ status: 'new', summary: 'ada@example.com, Other' }])
    const { id } = body.docs[0]
    const change = { status: 'done', note: 'Called', answers: { email: 'x@example.com' }, key: key(), locale: 'xx', summary: 'x' }
    expect((await site.request('PATCH', `/form-responses/${id}`, change, editor)).body.doc).toMatchObject({ status: 'done', note: 'Called', summary: 'ada@example.com, Other', answers: { email: 'ada@example.com', diet: 'other', detail: 'Nuts' } })
    for (const as of [undefined, site.tokens.customer]) expect((await site.request('PATCH', `/form-responses/${id}`, change, { as })).status).toBe(403)
  })

  it('exports every version’s questions, and no formulas', async () => {
    const { id } = await site.createForm({ title: 'Sign-up: “spring”' })
    await site.submit(id, { answers: { email: 'a@example.com', diet: 'other', detail: '=HYPERLINK("x"), then' } })
    const next = structuredClone(definition)
    next.pages[0]!.questions.splice(1, 2, { id: 'phone', type: 'phone', label: 'Phone' })
    await site.payload.update({ collection: 'forms', id, data: { definition: next, _status: 'published' }, overrideAccess: true } as never)
    await site.submit(id, { version: 2, answers: { email: 'b@example.com', phone: '+43 664 1234567' } })
    for (const as of [undefined, site.tokens.customer]) expect((await site.text(`/forms/${id}/export`, as)).status).toBe(404)
    const csv = await site.text(`/forms/${id}/export`, site.tokens.editor)
    expect(csv.headers.get('content-disposition')).toBe('attachment; filename="Sign-up-spring-responses.csv"')
    const lines = csv.body.split('\r\n')
    expect(lines[0]!.replace('\uFEFF', '')).toBe('Response,Sent,Status,Email,Phone,Diet (removed),Which? (removed),Note,Language')
    expect(lines[1]).toContain(`,New,a@example.com,,Other,"'=HYPERLINK(""x""), then",,`)
    expect(lines[2]).toContain(',New,b@example.com,+43 664 1234567,,,,')
    expect(lines).toHaveLength(4)
  })

  it('deletes responses its form no longer keeps, with what was done with them', async () => {
    const [short, forever] = [await send([email()], undefined, { keepDays: 30 }), await send([email()])]
    const count = async (form: number | string) => (await site.payload.count({ collection: 'form-responses', where: { form: { equals: form } }, overrideAccess: true } as never)).totalDocs
    later(29 * 1440)
    expect(await runFormTasks(site.payload)).toMatchObject({ deleted: 0 })
    later(2 * 1440)
    expect(await runFormTasks(site.payload)).toMatchObject({ deleted: 1 })
    expect([await count(short), await count(forever), await deliveries(short)]).toEqual([0, 1, []])
  })
})

describe('deleting', () => {
  it('stops when someone publishes in between that responses are kept', async () => {
    const id = await send([], undefined, { keepDays: 1 })
    later(3 * 1440)
    const real = site.payload.find
    let changed = false
    const spy = vi.spyOn(site.payload, 'find').mockImplementation((async (args: any) => {
      const found = await real.call(site.payload, args)
      if (!changed && args.collection === 'form-versions') { changed = true; await site.payload.update({ collection: 'forms', id, data: { keepDays: null, _status: 'published' }, overrideAccess: true } as never) }
      return found
    }) as never)
    expect(await runFormTasks(site.payload)).toMatchObject({ deleted: 0 })
    spy.mockRestore()
    expect(changed).toBe(true)
  })

  it('removes only what belongs to it, also after another deletion was refused', async () => {
    const own = await createSite({ submissions: { rateLimit: false } })
    const [first, second] = [await own.createForm(), await own.createForm()]
    expect((await own.submit(second.id, { answers: { email: 'ada@example.com' } })).body).toEqual({ ok: true })
    const response = (await own.payload.find({ collection: 'form-responses', overrideAccess: true } as never)).docs[0]!
    const user = (await own.payload.find({ collection: 'users', overrideAccess: true } as never)).docs[0]!
    await own.payload.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'forms', value: first.id }, user: { relationTo: 'users', value: user.id } }, overrideAccess: true } as never)
    const req = { payload: own.payload, context: {}, headers: new Headers() }
    await expect(own.payload.delete({ collection: 'forms', id: first.id, overrideAccess: true, overrideLock: false, req } as never)).rejects.toThrow(/locked/)
    await own.payload.delete({ collection: 'form-responses', id: response.id, overrideAccess: true, req } as never)
    expect((await own.request('GET', `/forms/${first.id}/live`)).status).toBe(200)
  }, 20_000)

  it('goes by what was published, never by a draft', async () => {
    const id = await send([email()])
    await site.payload.update({ collection: 'forms', id, draft: true, data: { keepDays: 1, _status: 'draft' }, overrideAccess: true } as never)
    await site.payload.update({ collection: 'forms', id, data: { _status: 'draft' }, overrideAccess: true } as never)
    later(3 * 1440)
    expect(await runFormTasks(site.payload)).toMatchObject({ deleted: 0 })
    vi.useRealTimers()
  })

  it('keeps everything when Payload refuses to delete the response', async () => {
    const id = await send([email()])
    const [{ response }] = await deliveries(id)
    const users = await site.payload.find({ collection: 'users', overrideAccess: true } as never)
    await site.payload.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'form-responses', value: response }, user: { relationTo: 'users', value: users.docs[0]!.id } }, overrideAccess: true } as never)
    const remove = (overrideLock: boolean) => site.payload.delete({ collection: 'form-responses', id: response, overrideAccess: true, overrideLock } as never)
    await expect(remove(false)).rejects.toThrow(/locked/)
    expect(await deliveries(id)).toHaveLength(1)
    await remove(true)
    expect(await deliveries(id)).toHaveLength(0)
  })
})

describe('a long export', () => {
  it('has every response once, also while others are deleted', async () => {
    const { id } = await site.createForm()
    const version = (await site.payload.find({ collection: 'form-versions', where: { form: { equals: id } }, overrideAccess: true } as never)).docs[0]!.id
    const now = new Date(Date.now() - 1000).toISOString()
    for (let i = 0; i < 850; i++) await site.payload.db.create({ collection: 'form-responses', data: { id: newId(), form: id, version, status: 'new', key: key(), answers: { email: `${i}@example.com` }, createdAt: now, updatedAt: now } } as never)
    const reader = (await site.send('GET', `/forms/${id}/export`, undefined, { as: site.tokens.editor })).body!.getReader()
    const text = new TextDecoder()
    let csv = text.decode((await reader.read()).value, { stream: true })
    const first = csv.trim().split('\r\n').slice(1).map((line) => line.split(',')[0])
    expect(first).toHaveLength(200)
    await site.payload.db.deleteMany({ collection: 'form-responses', where: { id: { in: first } } } as never)
    for (;;) { const { done, value } = await reader.read(); if (done) break; csv += text.decode(value, { stream: true }) }
    const rows = csv.trim().split('\r\n').slice(1).map((line) => line.split(',')[3])
    expect(rows).toHaveLength(850)
    expect(new Set(rows).size).toBe(850)
  }, 60_000)
})

describe('encrypted answers', () => {
  it('are never passed on or exported when the key is wrong', async () => {
    const safe = await createSite({ responses: { encrypt: 'a key of its own' }, submissions: { rateLimit: false }, followUps: { actions: [{ name: 'custom', label: 'x', run: (args) => run(args) }] } })
    run = vi.fn(async () => { throw new Error('busy') })
    const { id } = await safe.createForm({ followUps: [action('custom')] })
    await safe.submit(id, { answers: { email: 'secret@example.com' } })
    const other = await createSite({ responses: { encrypt: 'another key' } })
    const form = await other.createForm()
    await other.submit(form.id, { answers: { email: 'x@example.com' } })
    const [foreign, mine] = await Promise.all([other, safe].map(({ payload }) => payload.db.findOne({ collection: 'form-responses', where: {} } as never) as Promise<any>))
    await safe.payload.db.updateOne({ collection: 'form-responses', id: mine.id, data: { answers: foreign.answers } } as never)
    run = vi.fn(async () => {})
    later(2)
    await runFormTasks(safe.payload)
    expect(run).not.toHaveBeenCalled()
    expect((await safe.payload.find({ collection: 'form-deliveries', overrideAccess: true } as never)).docs).toMatchObject([{ status: 'waiting', error: 'The answers can’t be read with the current key.' }])
    vi.useRealTimers()
    expect((await safe.text(`/forms/${id}/export`, safe.tokens.editor)).body).toContain(',New,Can’t be read,Can’t be read,Can’t be read,')
  }, 30_000)

  it('are unreadable in the database and survive a change of status', async () => {
    const safe = await createSite({ responses: { encrypt: 'a key of its own' }, submissions: { rateLimit: false }, followUps: { actions: [{ name: 'custom', label: 'x', run: (args) => run(args) }] } })
    const { id } = await safe.createForm({ followUps: [action('custom')] })
    await safe.submit(id, { answers: { email: 'secret@example.com' } })
    expect(run.mock.calls[0]![0].response.answers).toEqual({ email: 'secret@example.com' })
    const stored = async () => JSON.stringify(await safe.payload.db.findOne({ collection: 'form-responses', where: { form: { equals: id } } } as never))
    expect(await stored()).toContain('v1.')
    expect(await stored()).not.toContain('secret@')
    const as = safe.tokens.editor
    const { docs: [doc] } = (await safe.request('GET', '/form-responses', undefined, { as })).body
    expect(doc.answers).toEqual({ email: 'secret@example.com' })
    expect((await safe.request('PATCH', `/form-responses/${doc.id}`, { status: 'done' }, { as })).body.doc).toMatchObject({ status: 'done', answers: { email: 'secret@example.com' } })
    expect((await safe.request('GET', `/form-responses/${doc.id}`, undefined, { as })).body.answers).toEqual({ email: 'secret@example.com' })
    expect(await stored()).not.toContain('secret@')
  })
})
