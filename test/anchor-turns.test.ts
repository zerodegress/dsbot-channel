import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { defineAdapterPlugin } from '@dsbot-channel/core/adapter-registry.js'
import { registryPlugin } from '@meta/registry-plugin.js'
import { NO_MEDIA, buildListenerHealth, buildStatus } from '@dsbot-channel/core/adapter-status.js'
import type { AdapterPorts, ChannelAdapter, InboundMessage, SendInput } from '@dsbot-channel/core/contract.js'
import { waitFor } from './wait.js'

function message(eventKey: string): InboundMessage {
  return {
    eventKey,
    chainId: eventKey,
    sessionKey: 'group:12345',
    replyTarget: 'chat:1',
    requestId: eventKey,
    source: { kind: 'x-anchor', instance: 'inst-a', peer: null, scope: 'group' },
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
  readonly kind = 'x-anchor'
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
    return 'chat:1'
  }
  status() {
    return buildStatus({
      channel: 'test:a',
      account: 'inst-a',
      bot: 'seal',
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
  readonly prompted: string[] = []
  onPrompt?: ((sessionId: string) => Promise<void> | void) | undefined
  readonly #ctx: Context

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  create(): Promise<{ sessionId: string }> {
    return Promise.resolve({ sessionId: 'session-unused' })
  }

  async prompt(request: { sessionId: string }): Promise<{ accepted: boolean }> {
    this.prompted.push(request.sessionId)
    await this.onPrompt?.(request.sessionId)
    const emit = (event: unknown): void => {
      this.#ctx.emit('session/event', { id: request.sessionId } as never, event as never)
    }
    emit({ type: 'turn/start' })
    emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } })
    emit({ type: 'turn/end' })
    return { accepted: true }
  }
}

interface Mounted {
  ctx: Context
  adapter: StubAdapter
  sessions: StubSessions
  warnings: string[]
  dir: string
}

const roots: string[] = []
const savedHome = process.env.DSH_HOME

beforeEach(() => {
  if (savedHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedHome
})

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
  if (savedHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedHome
})

function rosterDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsbot-anchor-'))
  roots.push(dir)
  mkdirSync(join(dir, 'bot'), { recursive: true })
  return dir
}

interface BotShape {
  name: string
  id: string
  sessionId: string
  segments?: unknown[]
}

function bot(name: string, id: string, sessionId: string, segments?: unknown[]): BotShape {
  return { name, id, sessionId, ...(segments === undefined ? {} : { segments }) }
}

function writeRoster(dir: string, bots: Record<string, BotShape>): void {
  writeFileSync(join(dir, 'bot', 'state.json'), JSON.stringify({ bots }), 'utf8')
}

async function mount(
  options: { botName?: string; session?: string; roster: Record<string, BotShape> },
): Promise<Mounted> {
  const dir = rosterDir()
  writeRoster(dir, options.roster)
  process.env.DSH_HOME = dir
  const warnings: string[] = []
  const ctx = new Context()
  ctx.logger.exporter({
    levels: { default: 3 },
    export(event: { args: unknown[] }) {
      warnings.push(event.args.map((arg) => String(arg)).join(' '))
    },
  })
  const sessions = new StubSessions(ctx)
  const adapter = new StubAdapter()
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', { resolve: () => Promise.resolve(undefined) })
      scope.provide('sessionController')
      scope.set('sessionController', sessions)
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(defineAdapterPlugin({ kind: 'x-anchor', create: () => adapter }))
  await ctx.plugin(entry, {
    adapters: [
      {
        kind: 'x-anchor',
        channel: 'test:a',
        ...(options.botName === undefined ? {} : { botName: options.botName }),
        ...(options.session === undefined ? {} : { session: options.session }),
        policy: {},
        transport: {},
      },
    ],
  })
  return { ctx, adapter, sessions, warnings, dir }
}

function turnsOf(ctx: Context): { snapshot(): { recent: { eventKey: string; outcome: string; code?: string }[] } } {
  return ctx.get('dsbot-channel.turns') as ReturnType<typeof turnsOf>
}

async function settle(ctx: Context, count: number): Promise<void> {
  await waitFor(() => turnsOf(ctx).snapshot().recent.length === count, `${count} turn record(s)`)
}

describe('a pinned anchor when the bot opens a new part', () => {
  test('fails the turn as session_stale, records it, and warns once across turns', async () => {
    const mounted = await mount({ session: 'session-b', roster: { one: bot('seal', 'seal', 'session-b') } })
    await mounted.adapter.inbound.onMessage(message('m-1'))
    await settle(mounted.ctx, 1)
    expect(mounted.sessions.prompted).toEqual(['session-b'])

    writeRoster(mounted.dir, {
      one: bot('seal', 'seal', 'session-c', [{ sessionId: 'session-b', endedAt: '2026-11-09T00:00:00Z' }]),
    })
    await mounted.adapter.inbound.onMessage(message('m-2'))
    await settle(mounted.ctx, 2)
    const failed = turnsOf(mounted.ctx).snapshot().recent.find((one) => one.eventKey === 'm-2')
    expect(failed).toMatchObject({ outcome: 'failed', code: 'session_stale' })

    await mounted.adapter.inbound.onMessage(message('m-3'))
    await settle(mounted.ctx, 3)
    expect(mounted.warnings.filter((line) => line.includes('session_stale'))).toHaveLength(1)
  })
})

describe('a botName anchor when the bot opens a new part', () => {
  test('follows the new segment on the next turn', async () => {
    const mounted = await mount({ botName: 'seal', roster: { one: bot('seal', 'seal', 'session-b') } })
    await mounted.adapter.inbound.onMessage(message('m-1'))
    await settle(mounted.ctx, 1)

    writeRoster(mounted.dir, {
      one: bot('seal', 'seal', 'session-c', [{ sessionId: 'session-b', endedAt: '2026-11-09T00:00:00Z' }]),
    })
    await mounted.adapter.inbound.onMessage(message('m-2'))
    await settle(mounted.ctx, 2)

    expect(mounted.sessions.prompted).toEqual(['session-b', 'session-c'])
  })

  test('a switch in the middle of a turn stays with the current turn', async () => {
    const mounted = await mount({ botName: 'seal', roster: { one: bot('seal', 'seal', 'session-b') } })
    mounted.sessions.onPrompt = (sessionId) => {
      if (sessionId !== 'session-b') return
      writeRoster(mounted.dir, {
        one: bot('seal', 'seal', 'session-c', [{ sessionId: 'session-b', endedAt: '2026-11-09T00:00:00Z' }]),
      })
    }
    await mounted.adapter.inbound.onMessage(message('m-1'))
    await settle(mounted.ctx, 1)
    expect(mounted.sessions.prompted).toEqual(['session-b'])
    expect(turnsOf(mounted.ctx).snapshot().recent[0]).toMatchObject({ outcome: 'replied' })

    mounted.sessions.onPrompt = undefined
    await mounted.adapter.inbound.onMessage(message('m-2'))
    await settle(mounted.ctx, 2)
    expect(mounted.sessions.prompted).toEqual(['session-b', 'session-c'])
  })
})
