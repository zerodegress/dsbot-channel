import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import corePlugin from '@dsbot-channel/core'
import { registryPlugin } from '@dsbot-channel/core/registry.js'
import { registryPlugin as rootRegistryPlugin } from '@meta/registry-plugin.js'
import { buildIdentity } from '@dsbot-channel/core/identity.js'
import p2pPlugin from '@dsbot-channel/p2p'
import entry from 'dsbot-channel'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { sendToPeer } from '@dsbot-channel/p2p/p2p-send.js'
import { freePortPair } from './ports.js'
import { waitFor } from './wait.js'

const REF = 'identity-late-secret'
const credentials = staticCredentials({ [REF]: 'shared-value' })
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

class StubSessions {
  readonly prompted: string[] = []

  create(): Promise<{ sessionId: string }> {
    return Promise.resolve({ sessionId: 'session-1' })
  }

  prompt(request: { content: readonly { text?: string }[] }): Promise<{ accepted: boolean }> {
    this.prompted.push(request.content.map((part) => part.text ?? '').join(''))
    return Promise.resolve({ accepted: true })
  }
}

interface StatusSnapshot {
  adapters: { channel: string; health?: { listenState?: string } }[]
}

function captureWarnings(ctx: Context): string[] {
  const lines: string[] = []
  ctx.logger.exporter({
    levels: { default: 3 },
    export(message: { args: unknown[] }) {
      lines.push(message.args.map((arg) => String(arg)).join(' '))
    },
  })
  return lines
}

async function gateway(identity: unknown): Promise<{ ctx: Context; sessions: StubSessions; warnings: string[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  const warnings = captureWarnings(ctx)
  const sessions = new StubSessions()
  await ctx.plugin({
    name: 'identity-late-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', sessions)
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(corePlugin, { identity })
  return { ctx, sessions, warnings }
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

async function listening(ctx: Context): Promise<void> {
  await waitFor(
    () => {
      const snapshot = (ctx.get('dsbot-channel.status') as { snapshot(): StatusSnapshot }).snapshot()
      return snapshot.adapters.length === 1 && snapshot.adapters[0]?.health?.listenState === 'listening'
    },
    'the late adapter to listen',
  )
}

async function deliver(port: number, to: string, body: string, eventId: string): Promise<void> {
  await sendToPeer({
    peer: { instance: 'p2p:b', secret: REF, url: `http://127.0.0.1:${port}` },
    credentials,
    to,
    body,
    eventId,
    sender: 'bot-b',
    instance: 'p2p:b',
  })
}

const bound = (instance: string): unknown => ({
  people: [{ id: 'alice', accounts: [{ kind: 'p2p', instance, accountId: 'bot-b' }] }],
})

describe('an identity account naming an instance that mounts later', () => {
  test('is kept, and the missing instance is handed to the caller instead of thrown', () => {
    const deferred: string[] = []
    const graph = buildIdentity(bound('p2p:a'), [], () => undefined, (error) => deferred.push(error.message))
    expect(deferred).toHaveLength(1)
    expect(deferred[0]).toContain('names an instance of kind "p2p" that is mounted nowhere')
    expect(graph.resolve({ kind: 'p2p', instance: 'p2p:a', accountId: 'bot-b' })).toBe('alice')

    const late: string[] = []
    const mounted = buildIdentity(
      bound('p2p:a'),
      [{ kind: 'p2p', instance: 'p2p:a', peers: [] }],
      () => undefined,
      (error) => late.push(error.message),
    )
    expect(late).toEqual([])
    expect(mounted.resolve({ kind: 'p2p', instance: 'p2p:a', accountId: 'bot-b' })).toBe('alice')
  })

  test('lets the gateway apply, then runs a turn once the instance mounts', async () => {
    const ports = await freePortPair()
    const { ctx, sessions } = await gateway(bound('p2p:a'))
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', ports[1]))
    await listening(ctx)

    await deliver(ports[0], 'bot-a', 'ping-identity', 'evt-identity')
    await waitFor(() => sessions.prompted.length === 1, 'the turn to start')
    expect(sessions.prompted[0]).toContain('ping-identity')
  })

  test('reports the missing instance on the first request and runs no turn', async () => {
    const ports = await freePortPair()
    const { ctx, sessions, warnings } = await gateway(bound('p2p:missing'))
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', ports[1]))
    await listening(ctx)

    await deliver(ports[0], 'bot-a', 'ping-missing', 'evt-missing')
    await waitFor(
      () => warnings.some((line) => line.includes('names an instance of kind "p2p" that is mounted nowhere')),
      'the missing instance to be reported',
    )
    expect(sessions.prompted).toEqual([])
  })

  test('is still refused at mount time on the old adapters list', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin({
      name: 'identity-legacy-services',
      apply(scope: Context) {
        scope.provide('credentials')
        scope.set('credentials', credentials)
        scope.provide('sessionController')
        scope.set('sessionController', new StubSessions())
      },
    })
    await ctx.plugin(rootRegistryPlugin)
    const failure = await ctx
      .plugin(entry, {
        identity: bound('p2p:missing'),
        adapters: [p2pConfig('p2p:a', 'bot-a', 0, 'p2p:b', 0)],
      })
      .then(
        () => 'mounted',
        (error: Error) => error.message,
      )
    expect(failure).toMatch(/names an instance of kind "p2p" that is mounted nowhere/)
  })
})
