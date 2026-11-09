import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { registryPlugin } from '@meta/registry-plugin.js'
import systemOne from '@dsbot-channel/core/system-one.js'
import { MailAdapter, parseMailConfig } from '@dsbot-channel/mail'
import type { MailConfig } from '@dsbot-channel/mail/adapter.js'
import type { Cursor, FetchedMail, MailTransport } from '@dsbot-channel/mail/transport.js'
import type { AdapterPorts, InboundMessage, InboundVerdict } from '@dsbot-channel/core/contract.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { waitFor } from './wait.js'

const HOOK = 'hook-secret-value'
const TOKEN = 'token-value'
const PEER = 'peer-secret-value'
const JUDGE = 'judge-secret-value'
const credentials = staticCredentials({
  'hook-ref': HOOK,
  'token-ref': TOKEN,
  'peer-ref': PEER,
  'judge-ref': JUDGE,
})

interface FakeState {
  queue: FetchedMail[]
  seen: number[]
  sent: { from: string; to: readonly string[]; raw: string }[]
  fetches: { mailbox: string; cursor: Cursor | undefined }[]
  closed: boolean
}

function fakeTransport(state: FakeState): MailTransport {
  return {
    async fetch(mailbox, cursor) {
      state.fetches.push({ mailbox, cursor })
      if (cursor === undefined) return { uidValidity: 7, maxUid: 0, messages: [] }
      const messages = state.queue.splice(0)
      return { uidValidity: 7, maxUid: 0, messages }
    },
    async markSeen(_mailbox, uids) {
      state.seen.push(...uids)
    },
    async append() {},
    async send(envelope, raw) {
      state.sent.push({ from: envelope.from, to: envelope.to, raw: raw.toString('utf8') })
    },
    async close() {
      state.closed = true
    },
  }
}

const ports = (verdicts: InboundVerdict[], received: InboundMessage[] = []): AdapterPorts => ({
  async onMessage(message) {
    received.push(message)
    return verdicts.shift() ?? { ok: true }
  },
  async resolveSecret() {
    return 'resolved-value'
  },
})

const mailBlock = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  from: 'bot@example.test',
  imap: {
    host: '127.0.0.1',
    port: 993,
    secure: true,
    user: 'bot@example.test',
    password: 'imap-ref',
    mailbox: 'INBOX',
    pollMs: 1000,
    ...((over.imap as Record<string, unknown> | undefined) ?? {}),
  },
  smtp: {
    host: '127.0.0.1',
    port: 465,
    secure: true,
    user: 'bot@example.test',
    password: 'smtp-ref',
    ...((over.smtp as Record<string, unknown> | undefined) ?? {}),
  },
  bots: ['bot@example.test'],
  lists: ['list@example.test'],
  ...Object.fromEntries(Object.entries(over).filter(([key]) => key !== 'imap' && key !== 'smtp')),
})

const p2pAdapter = {
  kind: 'p2p',
  channel: 'p2p:b',
  botName: 'bot-b',
  policy: { allow: { peers: ['inst-a'] }, deny: { words: ['spam'] } },
  transport: {
    listen: { host: '127.0.0.1', port: 0 },
    peers: [{ instance: 'inst-a', secret: 'peer-ref', botName: 'bot-a' }],
  },
}

const webhookAdapter = (over: Record<string, unknown> = {}) => ({
  kind: 'webhook',
  channel: 'gh:acme/api',
  botName: 'bot-a',
  policy: { allow: { peers: ['inst-a'] }, deny: { words: ['spam'] } },
  transport: {
    listen: { host: '127.0.0.1', port: 0 },
    secret: 'hook-ref',
    token: 'token-ref',
    api: 'http://127.0.0.1:1',
    login: 'acme-bot',
    bots: ['bot-a'],
    repos: ['acme/api'],
    ...over,
  },
})

const pipeline = {
  global: [
    { id: 'allow', type: 'allow' },
    { id: 'deny', type: 'deny' },
    {
      id: 'judge',
      type: 'judge',
      allowAtLeast: 0.5,
      question: { type: 'noul', instructions: 'Is this worth answering?', criteria: { true: 'yes', false: 'no' } },
    },
  ],
}

async function services(ctx: Context): Promise<void> {
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: () => Promise.resolve({ accepted: true }),
      })
    },
  })
}

async function mountProfile(adapters: unknown[] = [p2pAdapter, webhookAdapter()]): Promise<Context> {
  const ctx = new Context()
  await services(ctx)
  await ctx.plugin(systemOne as never, { credential: 'judge-ref', baseUrl: 'http://127.0.0.1:1', model: 'test-model' } as never)
  await ctx.plugin(registryPlugin)
  await ctx.plugin(entry, { pipeline, adapters } as never)
  return ctx
}

const roots: string[] = []

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('a 0.6.0 profile with four configuration blocks', () => {
  test('mounts p2p, webhook, judge and pipeline in one context', async () => {
    const ctx = await mountProfile()
    const status = ctx.get('dsbot-channel.status') as {
      snapshot(): { adapters: { channel: string; health: { boundPort: number | null } }[] }
    }
    const channels = status.snapshot().adapters.map((one) => one.channel)
    expect(channels.sort()).toEqual(['gh:acme/api', 'p2p:b'])
    for (const one of status.snapshot().adapters) expect(typeof one.health.boundPort).toBe('number')
  })

  test('mounts mail from a parsed block with a fake transport', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsbot-profile-mail-'))
    roots.push(dir)
    const parsed: MailConfig = parseMailConfig({
      kind: 'mail',
      channel: 'mail:bot',
      botName: 'bot-a',
      transport: mailBlock(),
    } as never)
    expect(parsed.imap.host).toBe('127.0.0.1')
    const state: FakeState = { queue: [], seen: [], sent: [], fetches: [], closed: false }
    const adapter = new MailAdapter(parsed, { transport: fakeTransport(state) })
    const handle = await adapter.start(ports([]))
    await waitFor(() => state.fetches.length > 0, 'the first mail poll')
    await handle.stop()
    expect(state.closed).toBe(true)
  })

  test('refuses bad webhook, mail and judge configuration with the field named', async () => {
    await expect(mountProfile([p2pAdapter, webhookAdapter({ surprise: true })])).rejects.toThrow(
      /transport names a field this adapter does not read/,
    )
    expect(() => parseMailConfig({ kind: 'mail', channel: 'mail:bot', botName: 'bot-a', transport: mailBlock({ imap: { secure: 'yes' } }) } as never)).toThrow(
      /secure/,
    )
    const ctx = new Context()
    await services(ctx)
    await expect(
      ctx.plugin(systemOne as never, { credential: 'judge-ref', baseUrl: 'http://127.0.0.1:1', model: 'm', surprise: true } as never),
    ).rejects.toThrow(/surprise/)
  })
})
