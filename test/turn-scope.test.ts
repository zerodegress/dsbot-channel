import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { defineAdapterPlugin } from '@dsbot-channel/core/adapter-registry.js'
import { registryPlugin } from '@meta/registry-plugin.js'
import { NO_MEDIA, buildListenerHealth, buildStatus } from '@dsbot-channel/core/adapter-status.js'
import type { AdapterPorts, ChannelAdapter, InboundMessage, SendInput } from '@dsbot-channel/core/contract.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { NO_TURN } from '@dsbot-channel/core/tool-errors.js'

const REF = '{{SECRET_turn_scope}}'
const credentials = staticCredentials({ [REF]: 'shared-value' })
function message(eventKey: string): InboundMessage {
  return {
    eventKey,
    chainId: eventKey,
    sessionKey: 'group:12345',
    replyTarget: '12345',
    requestId: eventKey,
    source: { kind: 'x-group', instance: 'inst-a', peer: null, scope: 'group' },
    author: { senderId: 'u1', kind: 'person', personId: 'alice' },
    rawText: 'hello',
    body: { text: 'hello', media: [], replyTo: null },
    transport: {
      messageId: eventKey,
      timestamp: 1,
      mentioned: { self: true, others: false, all: false },
      isReply: false,
      signature: null,
    },
    declared: { nickname: '', avatar: '' },
    adapter: {},
    receivedAt: 1,
  }
}

class StubAdapter implements ChannelAdapter {
  readonly kind = 'x-group'
  readonly guidance = { peer: 'peer guidance', group: 'group guidance' }
  readonly capabilities = {
    text: true,
    image: NO_MEDIA,
    file: NO_MEDIA,
    voice: NO_MEDIA,
    recall: false,
    history: { group: false, private: false },
    mention: true,
    reply: true,
    stream: false,
  }
  readonly sent: SendInput[] = []
  inbound!: AdapterPorts

  checkConfig(): void {}
  checkSessionKey(): string | undefined {
    return undefined
  }
  checkTarget(): string | undefined {
    return undefined
  }
  describeTargets(): string {
    return '12345'
  }
  status() {
    return buildStatus({
      channel: 'x:a',
      account: 'inst-a',
      bot: 'bot-a',
      health: buildListenerHealth({ listenState: 'stopped', boundPort: null, lastAuthenticatedAt: null, queueDepth: 0 }),
      counters: {
        authFailures: 0,
        unknownInstance: 0,
        unknownPaths: 0,
        underruns: 0,
        protocolMismatches: 0,
        staleSentAt: {},
        sendFailures: {},
        lastFailure: null,
      },
      capabilities: this.capabilities,
      attributes: { stableMessageId: true },
      quota: { softLimit: 0, hardLimit: 0 },
      sampledAt: 1,
      queueDepth: 0,
    })
  }
  async send(input: SendInput) {
    this.sent.push(input)
    return { ok: true as const, messageId: `m-${this.sent.length}`, duplicate: false }
  }
  async start(inbound: AdapterPorts) {
    this.inbound = inbound
    return { stop: () => Promise.resolve() }
  }
}

class StubSessions {
  lastSessionId = ''
  onPrompt?: (sessionId: string) => Promise<string | undefined> | string | undefined
  readonly #ctx: Context

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  create(): Promise<{ sessionId: string }> {
    return Promise.resolve({ sessionId: 'session-bot-a' })
  }

  async prompt(request: { sessionId: string; content: readonly { text?: string }[] }): Promise<{ accepted: boolean }> {
    this.lastSessionId = request.sessionId
    const answer = await this.onPrompt?.(request.sessionId)
    const emit = (event: unknown): void => {
      this.#ctx.emit('session/event', { id: request.sessionId } as never, event as never)
    }
    emit({ type: 'turn/start' })
    emit({
      type: 'assistant/message',
      data: { message: { content: answer === undefined ? [] : [{ type: 'text', text: answer }] } },
    })
    emit({ type: 'turn/end' })
    return { accepted: true }
  }
}

interface Tool {
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

interface TurnService {
  snapshot(): { recent: { eventKey: string }[] }
}

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function mount(): Promise<{
  ctx: Context
  sessions: StubSessions
  adapter: StubAdapter
  tools: Map<string, Tool>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'dsbot-channel-turn-scope-'))
  roots.push(dir)
  const ctx = new Context()
  ctx.logger.exporter({
    levels: { default: 3 },
    export(message: { args: unknown[] }) {
      void message
    },
  })
  const sessions = new StubSessions(ctx)
  const adapter = new StubAdapter()
  const tools = new Map<string, Tool>()
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', sessions)
      scope.provide('tools')
      scope.set('tools', {
        register: (definition: { name?: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) => {
          if (typeof definition.name === 'string') tools.set(definition.name, definition)
          return () => undefined
        },
      })
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(defineAdapterPlugin({ kind: 'x-group', create: () => adapter }))
  await ctx.plugin(entry, {
    impressions: { dir },
    adapters: [{ kind: 'x-group', channel: 'x:a', botName: 'bot-a', policy: {}, transport: {} }],
  })
  return { ctx, sessions, adapter, tools }
}

function parse(value: unknown): Record<string, unknown> {
  return JSON.parse(String(value)) as Record<string, unknown>
}

function tool(tools: Map<string, Tool>, name: string): Tool {
  const found = tools.get(name)
  if (found === undefined) throw new Error(`tool "${name}" was not registered`)
  return found
}

async function settle(ctx: Context, eventKey: string, timeoutMs = 3000): Promise<void> {
  const service = ctx.get('dsbot-channel.turns') as TurnService | undefined
  if (service === undefined) throw new Error('the turn service was not registered')
  const started = Date.now()
  while (!service.snapshot().recent.some((one) => one.eventKey === eventKey)) {
    if (Date.now() - started > timeoutMs) throw new Error(`turn ${eventKey} did not settle`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('what a channel turn leaves behind', () => {
  test('a turn answers implicitly, and a settled turn loses its source', async () => {
    const { ctx, sessions, adapter, tools } = await mount()
    let inherited: Record<string, unknown> | undefined
    sessions.onPrompt = async (sessionId) => {
      inherited = parse(await tool(tools, 'send_text').execute({ text: 'inside' }, { agent: { id: sessionId } }))
      return undefined
    }

    await adapter.inbound.onMessage(message('m-1'))
    await settle(ctx, 'm-1')

    expect(inherited).toMatchObject({ ok: true, channel: 'x:a', target: '12345' })
    const sessionId = sessions.lastSessionId
    expect(
      parse(await tool(tools, 'send_text').execute({ text: 'after' }, { agent: { id: sessionId } })),
    ).toMatchObject({ ok: false, code: 'no_source' })
    expect(
      parse(
        await tool(tools, 'send_text').execute(
          { text: 'after', channel: 'x:a', target: '12345' },
          { agent: { id: sessionId } },
        ),
      ),
    ).toMatchObject({ ok: true, channel: 'x:a', target: '12345' })
    expect(adapter.sent.map((one) => one.body)).toEqual(['inside', 'after'])
  })

  test('without a source a push must name channel and target', async () => {
    const { tools } = await mount()
    const exec = { agent: { id: 'session-bot-a' } }

    expect(parse(await tool(tools, 'send_text').execute({ text: 'x' }, exec))).toMatchObject({
      ok: false,
      code: 'no_source',
    })
    expect(
      parse(await tool(tools, 'send_text').execute({ text: 'x', channel: 'x:a', target: '12345' }, exec)),
    ).toMatchObject({ ok: true, channel: 'x:a', target: '12345' })
  })

  test('turn-bound tools refuse a session whose turn has settled', async () => {
    const { ctx, sessions, adapter, tools } = await mount()
    await adapter.inbound.onMessage(message('m-1'))
    await settle(ctx, 'm-1')
    const exec = { agent: { id: sessions.lastSessionId } }
    const cases: [string, Record<string, unknown>][] = [
      ['no_reply', {}],
      ['decline', { reason: 'policy' }],
      ['impression_put', { text: 'a note', kind: 'fact' }],
      ['impression_get', { scope: 'group' }],
      ['impression_forget', { all: true }],
    ]

    for (const [name, args] of cases) {
      await expect(tool(tools, name).execute(args, exec)).rejects.toThrow(NO_TURN)
    }
  })

  test('two turns in one session each carry their own source', async () => {
    const { ctx, sessions, adapter, tools } = await mount()
    const inherited: Record<string, unknown>[] = []
    let turns = 0
    sessions.onPrompt = async (sessionId) => {
      turns += 1
      inherited.push(
        parse(await tool(tools, 'send_text').execute({ text: `push ${turns}` }, { agent: { id: sessionId } })),
      )
      return undefined
    }

    await adapter.inbound.onMessage(message('m-1'))
    await settle(ctx, 'm-1')
    await adapter.inbound.onMessage(message('m-2'))
    await settle(ctx, 'm-2')

    expect(inherited).toHaveLength(2)
    for (const one of inherited) expect(one).toMatchObject({ ok: true, channel: 'x:a', target: '12345' })
    expect(adapter.sent.map((one) => one.body)).toEqual(['push 1', 'push 2'])
  })

  test('a turn that does not push still sends its answer', async () => {
    const { ctx, sessions, adapter } = await mount()
    sessions.onPrompt = async () => 'hello back'

    await adapter.inbound.onMessage(message('m-1'))
    await settle(ctx, 'm-1')

    expect(adapter.sent.map((one) => one.body)).toEqual(['hello back'])
  })
})
