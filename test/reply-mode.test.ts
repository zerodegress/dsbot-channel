import { describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { defineAdapterPlugin } from '@dsbot-channel/core/adapter-registry.js'
import { registryPlugin } from '@meta/registry-plugin.js'
import { buildListenerHealth, buildStatus, NO_MEDIA } from '@dsbot-channel/core/adapter-status.js'
import type {
  AdapterPorts,
  ChannelAdapter,
  InboundMessage,
  InboundVerdict,
  SendInput,
  SendResult,
} from '@dsbot-channel/core/contract.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { waitFor } from './wait.js'

const REF = '{{SECRET_reply}}'
const credentials = staticCredentials({ [REF]: 'shared-value' })

let queue: InboundMessage[] = []
let verdicts: InboundVerdict[] = []
let outbound: SendInput[] = []

function message(eventKey: string, text = 'hello', instance = 'inst-a'): InboundMessage {
  return {
    eventKey,
    chainId: eventKey,
    sessionKey: 'demo:chat-1',
    replyTarget: 'chat-1',
    requestId: eventKey,
    source: { kind: 'x-demo', instance, peer: 'inst-a', scope: 'p2p' },
    author: { senderId: 'bot-a', kind: 'bot', personId: null },
    rawText: text,
    body: { text, media: [], replyTo: null },
    transport: { messageId: eventKey, timestamp: 1, mentioned: { self: false, others: false, all: false }, isReply: false, signature: null },
    declared: { nickname: '', avatar: '' },
    adapter: {},
    receivedAt: 1,
  }
}

class DemoAdapter implements ChannelAdapter {
  readonly kind = 'x-demo'
  readonly guidance = { peer: 'peer guidance', group: 'group guidance' }
  readonly capabilities = {
    text: true,
    image: NO_MEDIA,
    file: NO_MEDIA,
    voice: NO_MEDIA,
    recall: false,
    history: { group: false, private: false },
    mention: false,
    reply: true,
    stream: false,
  }

  checkConfig(): void {}
  checkSessionKey(): string | undefined {
    return undefined
  }
  checkTarget(): string | undefined {
    return undefined
  }
  describeTargets(): string {
    return 'chat-1'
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
  async send(input: SendInput): Promise<SendResult> {
    outbound.push(input)
    return { ok: true, messageId: 'm-1', duplicate: false }
  }
  async start(ports: AdapterPorts) {
    for (const one of queue) {
      verdicts.push(await ports.onMessage(one))
    }
    return { stop: () => Promise.resolve() }
  }
}

const demoAdapter = { kind: 'x-demo', create: () => new DemoAdapter() }

const prompted: string[] = []

async function mount(
  reply: unknown,
  options: {
    withTools?: boolean
    answer?: string
    adapter?: Record<string, unknown>
    turn?: Record<string, unknown>
  } = {},
): Promise<Context> {
  const ctx = new Context()
  const answer = options.answer ?? 'a plain answer'
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: (request: { sessionId: string; content: readonly { type: string; text?: string }[] }) => {
          prompted.push(request.content.map((part) => part.text ?? '').join(''))
          const emit = (event: unknown): void => {
            ctx.emit('session/event', { id: request.sessionId } as never, event as never)
          }
          emit({ type: 'turn/start' })
          emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: answer }] } } })
          emit({ type: 'turn/end' })
          return Promise.resolve({ accepted: true })
        },
      })
      if (options.withTools !== false) {
        scope.provide('tools')
        scope.set('tools', { register: () => () => undefined })
      }
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(defineAdapterPlugin(demoAdapter))
  await ctx.plugin(registryPlugin)
  await ctx.plugin(registryPlugin)
  await ctx.plugin(entry, {
    reply,
    ...(options.turn === undefined ? {} : { turn: options.turn }),
    adapters: [
      {
        kind: 'x-demo',
        channel: 'inst-a',
        botName: 'bot-a',
        policy: {},
        transport: {},
        ...(options.adapter ?? {}),
      },
    ],
  })
  return ctx
}

type TurnReader = { snapshot(): { recent: { outcome: string }[]; dropped: number; replied: number; empty: number } }

function turnsOf(ctx: Context): TurnReader {
  return ctx.get('dsbot-channel.turns') as TurnReader
}

describe('a rule keyed by the peer name on the wire', () => {
  test('matches the name the event carries, not this adapter', async () => {
    queue = [message('e-name-1', 'hello', 'peer-x')]
    verdicts = []
    outbound = []
    const ctx = await mount({ rules: [{ when: { source: { instance: 'peer-x' } }, mode: 'tool' }] })

    await waitFor(() => turnsOf(ctx).snapshot().recent.some((one) => one.outcome === 'dropped'), 'the turn to be dropped')
    expect(turnsOf(ctx).snapshot()).toMatchObject({ dropped: 1, replied: 0 })
    expect(outbound).toHaveLength(0)
  })

  test('no longer matches the name a peer used before the merge', async () => {
    queue = [message('e-name-2')]
    verdicts = []
    outbound = []
    const ctx = await mount({ rules: [{ when: { source: { instance: 'self' } }, mode: 'tool' }] })

    await waitFor(() => turnsOf(ctx).snapshot().recent.some((one) => one.outcome === 'replied'), 'the turn to reply')
    expect(turnsOf(ctx).snapshot()).toMatchObject({ dropped: 0, replied: 1 })
    expect(outbound).toHaveLength(1)
  })
})

describe('the top level supplies defaults an adapter can replace', () => {
  test('a top-level default reaches an adapter that writes no reply block', async () => {
    queue = [message('e-layer-1')]
    verdicts = []
    outbound = []
    await mount({ default: 'auto' })

    expect(verdicts).toEqual([{ ok: true }])
    await waitFor(() => outbound.length === 1, 'the answer to be sent')
    expect(outbound).toHaveLength(1)
  })

  test('an adapter replaces only the reply keys it writes', async () => {
    queue = [message('e-layer-2')]
    verdicts = []
    outbound = []
    await mount({ default: 'tool' }, { adapter: { reply: { byScope: { p2p: 'auto' } } } })

    expect(verdicts).toEqual([{ ok: true }])
    await waitFor(() => outbound.length === 1, 'the answer to be sent')
    expect(outbound).toHaveLength(1)
  })

  test('the status names which level supplied each key, never a value', async () => {
    queue = [message('e-layer-3')]
    verdicts = []
    outbound = []
    const ctx = await mount(
      { default: 'auto', rules: [{ when: { source: { kind: 'x-demo' } }, mode: 'tool' }] },
      { adapter: { reply: { default: 'tool' } } },
    )
    await waitFor(() => turnsOf(ctx).snapshot().recent.length === 1, 'the turn to finish')

    const status = ctx.get('dsbot-channel.status') as {
      snapshot(): { config: { channel: string; layers: Record<string, string> }[] }
    }
    expect(status.snapshot().config).toEqual([
      {
        channel: 'inst-a',
        layers: { 'reply.default': 'adapter', 'reply.rules': 'global' },
      },
    ])
  })
})

describe('the turn block follows the same per-key rule', () => {
  test('an adapter coalesce window replaces the top-level one', async () => {
    queue = [message('e-turn-1')]
    verdicts = []
    outbound = []
    prompted.length = 0
    const ctx = await mount({ default: 'auto' }, { turn: { coalesceMs: 1_000 }, adapter: { turn: { coalesceMs: 0 } } })

    await waitFor(() => prompted.length === 1, 'the turn to prompt', 500)
    expect(prompted).toHaveLength(1)
    await waitFor(() => turnsOf(ctx).snapshot().recent.length === 1, 'the turn to finish')
  })

  test('the status names the turn keys by level', async () => {
    queue = []
    verdicts = []
    outbound = []
    const ctx = await mount(
      { default: 'auto' },
      { turn: { coalesceMs: 1_000 }, adapter: { turn: { maxBatch: 1 } } },
    )

    const status = ctx.get('dsbot-channel.status') as {
      snapshot(): { config: { channel: string; layers: Record<string, string> }[] }
    }
    expect(status.snapshot().config[0]?.layers).toMatchObject({
      'turn.coalesceMs': 'global',
      'turn.maxBatch': 'adapter',
    })
  })
})

describe('a session that must answer with a tool', () => {
  test('a plain text answer is dropped, counted and not sent', async () => {
    queue = [message('e1')]
    verdicts = []
    outbound = []
    const ctx = await mount({ default: 'tool' })

    expect(verdicts).toEqual([{ ok: true }])
    await waitFor(() => turnsOf(ctx).snapshot().recent.some((one) => one.outcome === 'dropped'), 'the turn to be dropped')
    expect(turnsOf(ctx).snapshot()).toMatchObject({ dropped: 1, replied: 0, empty: 0 })
    expect(outbound).toHaveLength(0)
  })

  test('the same answer is sent when the mode is auto', async () => {
    queue = [message('e2')]
    verdicts = []
    outbound = []
    await mount({ default: 'auto' })

    await waitFor(() => outbound.length === 1, 'the answer to be sent')
    expect(outbound).toHaveLength(1)
    expect(outbound[0]?.body).toBe('a plain answer')
  })

  test('a profile that can choose tool mode needs the tools service', async () => {
    await expect(mount({ default: 'tool' }, { withTools: false })).rejects.toThrow(/tools service is required/)
    await expect(mount({ byScope: { p2p: 'tool' } }, { withTools: false })).rejects.toThrow(/tools service is required/)
    await expect(mount({ rules: [{ when: {}, mode: 'tool' }] }, { withTools: false })).rejects.toThrow(
      /tools service is required/,
    )
  })
})

describe('what a tool-mode turn is told', () => {
  test('guidance and the mode block ride the first tool turn, and only the mode block is new later', async () => {
    queue = [message('e3', 'hello'), message('e4', 'hello')]
    verdicts = []
    prompted.length = 0
    await mount({ rules: [{ when: { body: { text: { words: ['hello'] } } }, mode: 'tool' }] })
    await waitFor(() => prompted.length === 2, 'both turns to prompt')

    expect(verdicts).toEqual([{ ok: true }, { ok: true }])
    expect(prompted[0]).toMatch(/^\[x-demo\] peer guidance\n\[tool-mode\] .+\n\n\[x-demo:inst-a · p2p:inst-a · bot-a \(bot\)\] hello$/)
    expect(prompted[1]).toBe('[x-demo:inst-a · p2p:inst-a · bot-a (bot)] hello')
  })

  test('switching back to auto and into tool again repeats only the mode block', async () => {
    queue = [message('e5', 'plain'), message('e6', 'use-tool')]
    verdicts = []
    prompted.length = 0
    await mount({
      default: 'auto',
      rules: [{ when: { body: { text: { words: ['use-tool'] } } }, mode: 'tool' }],
    })
    await waitFor(() => prompted.length === 2, 'both turns to prompt')

    expect(prompted[0]).toBe('[x-demo] peer guidance\n\n[x-demo:inst-a · p2p:inst-a · bot-a (bot)] plain')
    expect(prompted[1]).toMatch(/^\[tool-mode\] .+\n\n\[x-demo:inst-a · p2p:inst-a · bot-a \(bot\)\] use-tool$/)
  })
})
