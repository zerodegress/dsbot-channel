import { afterEach, describe, expect, test } from 'vitest'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import corePlugin from '@dsbot-channel/core'
import { registryPlugin } from '@dsbot-channel/core/registry.js'
import p2pPlugin from '@dsbot-channel/p2p'
import webhookPlugin from '@dsbot-channel/webhook'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { sendToPeer } from '@dsbot-channel/p2p/p2p-send.js'
import { freePortPair } from './ports.js'
import { waitFor } from './wait.js'

const REF = 'late-mount-secret'
const credentials = staticCredentials({ [REF]: 'shared-value' })

const contexts: Context[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  while (servers.length > 0) {
    const server = servers.pop()!
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

class StubSessions {
  readonly prompted: string[] = []
  readonly #ctx: Context

  constructor(ctx: Context) {
    this.#ctx = ctx
  }

  create(): Promise<{ sessionId: string }> {
    return Promise.resolve({ sessionId: 'session-1' })
  }

  prompt(request: { sessionId: string; content: readonly { text?: string }[] }): Promise<{ accepted: boolean }> {
    const text = request.content.map((part) => part.text ?? '').join('')
    this.prompted.push(text)
    const emit = (event: unknown): void => {
      this.#ctx.emit('session/event', { id: request.sessionId } as never, event as never)
    }
    emit({ type: 'turn/start' })
    const content = text.includes('reply:') ? [] : [{ type: 'text', text: `reply:${text}` }]
    emit({ type: 'assistant/message', data: { message: { content } } })
    emit({ type: 'turn/end' })
    return Promise.resolve({ accepted: true })
  }
}

interface StatusSnapshot {
  adapters: { channel: string; health?: { listenState?: string } }[]
}

function statusOf(ctx: Context): StatusSnapshot {
  return (ctx.get('dsbot-channel.status') as { snapshot(): StatusSnapshot }).snapshot()
}

async function gateway(): Promise<{ ctx: Context; sessions: StubSessions }> {
  const ctx = new Context()
  contexts.push(ctx)
  const sessions = new StubSessions(ctx)
  await ctx.plugin({
    name: 'late-mount-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', sessions)
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(corePlugin, {})
  return { ctx, sessions }
}

function p2pConfig(channel: string, botName: string, port: number, peer: string, peerPort: number): Record<string, unknown> {
  return {
    channel,
    botName,
    transport: {
      peers: [{ instance: peer, secret: REF, url: `http://127.0.0.1:${peerPort}` }],
      listen: { host: '127.0.0.1', port },
    },
  }
}

async function deliver(
  instance: string,
  bot: string,
  port: number,
  body: string,
  eventId: string,
  sender: string,
  senderBot: string,
): Promise<void> {
  await sendToPeer({
    peer: { instance, secret: REF, url: `http://127.0.0.1:${port}` },
    credentials,
    to: bot,
    body,
    eventId,
    sender: senderBot,
    instance: sender,
  })
}

async function listening(ctx: Context, count: number): Promise<void> {
  await waitFor(
    () => {
      const snapshot = statusOf(ctx)
      return (
        snapshot.adapters.length === count &&
        snapshot.adapters.every((one) => one.health?.listenState === 'listening')
      )
    },
    `${count} late adapters to listen`,
  )
}

describe('an adapter mounted after the gateway', () => {
  test('runs a turn and sends its answer back to the peer', async () => {
    const ports = await freePortPair()
    const answers: string[] = []
    const server = createServer((request, response) => {
      let raw = ''
      request.on('data', (chunk: Buffer) => {
        raw += chunk.toString()
      })
      request.on('end', () => {
        answers.push(raw)
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ duplicate: false, messageId: 'p2p-answer-1' }))
      })
    })
    await new Promise<void>((resolve) => server.listen(ports[1], '127.0.0.1', resolve))
    servers.push(server)

    const { ctx, sessions } = await gateway()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', ports[1]))
    await listening(ctx, 1)

    await deliver('p2p:b', 'bot-a', ports[0], 'ping-late-1', 'evt-late-1', 'p2p:b', 'bot-b')
    await waitFor(() => sessions.prompted.length === 1, 'the late instance to run its turn')
    expect(sessions.prompted[0]).toContain('[p2p:p2p:b ')
    expect(sessions.prompted[0]).toContain('ping-late-1')
    await waitFor(() => answers.length === 1, 'the answer to reach the peer')
    expect(answers[0]).toContain('reply:')
    expect(answers[0]).toContain('ping-late-1')
  })

  test('two instances keep their own channel and carry both directions', async () => {
    const ports = await freePortPair()
    const { ctx, sessions } = await gateway()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', ports[1]))
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:b', 'bot-b', ports[1], 'p2p:a', ports[0]))
    await listening(ctx, 2)
    expect(statusOf(ctx).adapters.map((one) => one.channel).sort()).toEqual(['p2p:a', 'p2p:b'])

    await deliver('p2p:a', 'bot-b', ports[1], 'ping-a-to-b', 'evt-a', 'p2p:a', 'bot-a')
    await waitFor(() => sessions.prompted.length === 2, 'the first round trip')
    expect(sessions.prompted[0]).toContain('[p2p:p2p:a ')
    expect(sessions.prompted[0]).toContain('ping-a-to-b')
    expect(sessions.prompted[1]).toContain('[p2p:p2p:b ')
    expect(sessions.prompted[1]).toContain('reply:')

    await deliver('p2p:b', 'bot-a', ports[0], 'ping-b-to-a', 'evt-b', 'p2p:b', 'bot-b')
    await waitFor(() => sessions.prompted.length === 4, 'the second round trip')
    expect(sessions.prompted[2]).toContain('[p2p:p2p:b ')
    expect(sessions.prompted[2]).toContain('ping-b-to-a')
    expect(sessions.prompted[3]).toContain('[p2p:p2p:a ')
    expect(sessions.prompted[3]).toContain('reply:')
  })

  test('a refused mount leaves the instance already mounted in place', async () => {
    const ports = await freePortPair()
    const { ctx } = await gateway()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-shared', ports[0], 'p2p:b', ports[1]))
    await listening(ctx, 1)
    const webhook = {
      channel: 'webhook:w',
      botName: 'bot-shared',
      transport: {
        listen: { host: '127.0.0.1', port: 0, path: '/hook' },
        secret: REF,
        token: REF,
        login: 'bot-shared',
      },
    }
    await expect(ctx.plugin(webhookPlugin, webhook)).rejects.toThrow(/one bot speaks with one voice/)
    expect(statusOf(ctx).adapters.map((one) => one.channel)).toEqual(['p2p:a'])
    const peers = ctx.get('dsbot-channel.peers') as unknown[]
    expect(peers).toHaveLength(1)
  })
})
