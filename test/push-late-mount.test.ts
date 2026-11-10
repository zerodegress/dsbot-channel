import { afterEach, describe, expect, test } from 'vitest'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import corePlugin from '@dsbot-channel/core'
import { AdapterRegistry, MOUNT_SERVICE, REGISTRY_SERVICE } from '@dsbot-channel/core/adapter-registry.js'
import type { RegisteredAdapter } from '@dsbot-channel/core/adapter-registry.js'
import { makeAdapterPlugin } from '@dsbot-channel/core/adapter-plugin.js'
import { registryPlugin } from '@dsbot-channel/core/registry.js'
import onebotPlugin from '@dsbot-channel/onebot'
import p2pPlugin from '@dsbot-channel/p2p'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { freePortPair } from './ports.js'
import { waitFor } from './wait.js'

const REF = 'push-late-secret'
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

interface Definition {
  name: string
  description: string
  execute(args: unknown, exec: unknown): Promise<string>
}

interface Harness {
  ctx: Context
  tool(name: string): Definition
  warnings: string[]
}

async function harness(gateway: Record<string, unknown> = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const definitions = new Map<string, Definition>()
  const warnings: string[] = []
  ctx.logger.exporter({
    levels: { default: 3 },
    export(message: { args: unknown[] }) {
      warnings.push(message.args.map((arg) => String(arg)).join(' '))
    },
  })
  await ctx.plugin({
    name: 'push-late-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: () => Promise.resolve({ accepted: true }),
      })
      scope.provide('tools')
      scope.set('tools', {
        register: (definition: Definition) => {
          definitions.set(definition.name, definition)
          return () => {
            if (definitions.get(definition.name) === definition) definitions.delete(definition.name)
          }
        },
      })
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(corePlugin, gateway)
  return {
    ctx,
    tool(name) {
      const found = definitions.get(name)
      if (found === undefined) throw new Error(`tool "${name}" is not registered`)
      return found
    },
    warnings,
  }
}

async function recorder(port: number): Promise<{ port: number; bodies: string[]; paths: string[] }> {
  const bodies: string[] = []
  const paths: string[] = []
  const server = createServer((request, response) => {
    paths.push(request.url ?? '')
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ status: 'ok', retcode: 0, duplicate: false, messageId: `m-${bodies.length}`, data: { message_id: 77 } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  servers.push(server)
  return { port, bodies, paths }
}

function p2pConfig(channel: string, botName: string, listen: number, peer: string, peerBot: string, peerPort: number): Record<string, unknown> {
  return {
    channel,
    botName,
    transport: {
      peers: [{ instance: peer, botName: peerBot, secret: REF, url: `http://127.0.0.1:${peerPort}` }],
      listen: { host: '127.0.0.1', port: listen },
    },
  }
}

interface Snapshot {
  adapters: { channel: string; health: { boundPort: number | null; listenState?: string } }[]
}

async function listening(ctx: Context, count: number): Promise<Snapshot> {
  let held: Snapshot = { adapters: [] }
  await waitFor(
    () => {
      held = (ctx.get('dsbot-channel.status') as { snapshot(): Snapshot }).snapshot()
      return held.adapters.length === count && held.adapters.every((one) => one.health.listenState === 'listening')
    },
    `${count} adapters to listen`,
  )
  return held
}

function json(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>
}

describe('a push tool follows the live channel set', () => {
  test('A: an adapter mounted after the gateway is addressable at once', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, tool } = await harness()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    const sent = json(await tool('send_text').execute({ text: 'hello-late', channel: 'p2p:a', target: 'p2p:b' }, {}))
    expect(sent.ok).toBe(true)
    await waitFor(() => peer.bodies.length === 1, 'the peer to receive the push')
    expect(peer.bodies[0]).toContain('hello-late')

    const unknown = json(await tool('send_text').execute({ text: 'x', channel: 'p2p:nope', target: 'p2p:b' }, {}))
    expect(unknown.code).toBe('unknown_channel')
    expect(String(unknown.reason)).toContain('Known channels: p2p:a')
  })

  test('B: the send_text description follows the live channels', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, tool } = await harness()
    expect(tool('send_text').description).toContain('No channel is configured')

    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)
    expect(tool('send_text').description).toContain('p2p:a')
    expect(tool('send_text').description).not.toContain('No channel is configured')
  })

  test('C: two instances mounted after the gateway each carry their own channel', async () => {
    const ports = await freePortPair()
    const pair = await freePortPair()
    const forA = await recorder(pair[0])
    const forB = await recorder(pair[1])
    const { ctx, tool } = await harness()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', forA.port))
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:b', 'bot-b', ports[1], 'p2p:a', 'bot-a', forB.port))
    const status = await listening(ctx, 2)
    expect(status.adapters.map((one) => one.channel).sort()).toEqual(['p2p:a', 'p2p:b'])

    expect(json(await tool('send_text').execute({ text: 'to-b', channel: 'p2p:a', target: 'p2p:b' }, {})).ok).toBe(true)
    await waitFor(() => forA.bodies.length === 1, 'the first channel to send')
    expect(forA.bodies[0]).toContain('to-b')
    expect(forB.bodies).toHaveLength(0)

    expect(json(await tool('send_text').execute({ text: 'to-a', channel: 'p2p:b', target: 'p2p:a' }, {})).ok).toBe(true)
    await waitFor(() => forB.bodies.length === 1, 'the second channel to send')
    expect(forB.bodies[0]).toContain('to-a')
    expect(forA.bodies).toHaveLength(1)
  })

  test('D: two live instances on one channel are still refused, and the first stays', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx } = await harness()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:dup', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    await expect(
      ctx.plugin(p2pPlugin, p2pConfig('p2p:dup', 'bot-b', ports[1], 'p2p:a', 'bot-a', peer.port)),
    ).rejects.toThrow(/adapter_channel_duplicate: channel "p2p:dup" is declared twice/)
    expect((ctx.get('dsbot-channel.peers') as unknown[])).toHaveLength(1)
    const status = (ctx.get('dsbot-channel.status') as { snapshot(): Snapshot }).snapshot()
    expect(status.adapters.map((one) => one.channel)).toEqual(['p2p:dup'])
  })
})

describe('an unmounted adapter leaves the gateway', () => {
  test('E and H: the same channel mounts again after a dispose, on a fresh port', async () => {
    const ports = await freePortPair()
    const next = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, tool } = await harness()
    const first = await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    await first.dispose()
    expect((ctx.get('dsbot-channel.peers') as unknown[])).toHaveLength(0)

    const second = await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', next[0], 'p2p:b', 'bot-b', peer.port))
    const status = await listening(ctx, 1)
    expect(status.adapters).toHaveLength(1)
    expect(status.adapters[0]?.channel).toBe('p2p:a')
    expect(status.adapters[0]?.health.boundPort).toBe(next[0])
    expect((ctx.get('dsbot-channel.peers') as unknown[])).toHaveLength(1)

    const sent = json(await tool('send_text').execute({ text: 'after-reload', channel: 'p2p:a', target: 'p2p:b' }, {}))
    expect(sent.ok).toBe(true)
    await waitFor(() => peer.bodies.some((body) => body.includes('after-reload')), 'the reloaded channel to send')
    await second.dispose()
  })

  test('F: a disposed channel answers unknown_channel and frees its port', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, tool } = await harness()
    const adapter = await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    await adapter.dispose()
    const sent = json(await tool('send_text').execute({ text: 'gone', channel: 'p2p:a', target: 'p2p:b' }, {}))
    expect(sent.ok).toBe(false)
    expect(sent.code).toBe('unknown_channel')
    expect(tool('send_text').description).toContain('No channel is configured')

    const rebind = createServer()
    await new Promise<void>((resolve, reject) => {
      rebind.once('error', reject)
      rebind.listen(ports[0], '127.0.0.1', resolve)
    })
    servers.push(rebind)
  })
})

describe('the capability tools read the same live set', () => {
  test('G1: send_image and read_history see a channel mounted after the gateway', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, tool } = await harness()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    const image = json(
      await tool('send_image').execute({ url: `http://127.0.0.1:${peer.port}/x.png`, channel: 'p2p:a', target: 'p2p:b' }, {}),
    )
    expect(image.code).not.toBe('unknown_channel')
    expect(image.ok).toBe(true)

    const history = json(await tool('read_history').execute({ channel: 'p2p:a' }, {}))
    expect(history.code).not.toBe('unknown_channel')
  })

  test('G2: send_image really reaches the transport of a late onebot adapter', async () => {
    const api = await recorder(await freePortPair().then((pair) => pair[0]))
    const listen = await freePortPair()
    const { ctx, tool } = await harness()
    await ctx.plugin(onebotPlugin, {
      channel: 'onebot:qq',
      botName: 'bot-q',
      transport: {
        protocol: 'http',
        selfId: '10001',
        listen: { host: '127.0.0.1', port: listen[0], path: '/onebot/event' },
        api: { url: `http://127.0.0.1:${api.port}`, timeoutMs: 2000 },
      },
    })
    await listening(ctx, 1)

    const sent = json(
      await tool('send_image').execute({ url: 'http://127.0.0.1:9/x.png', channel: 'onebot:qq', target: 'group:12345' }, {}),
    )
    expect(sent.ok).toBe(true)
    await waitFor(() => api.bodies.length === 1, 'the onebot api to be called')
    expect(api.paths[0]).toBe('/send_group_msg')
    expect(api.bodies[0]).toContain('image')
  })
})

describe('compatibility with an older core', () => {
  test('I: an adapter plugin mounts and disposes when the mount service has no remove', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const registry = new AdapterRegistry()
    const added: RegisteredAdapter[] = []
    const unusedFactory = (() => {
      throw new Error('this probe never mounts a transport')
    }) as never
    registry.register('x-probe', unusedFactory)
    ctx.provide(REGISTRY_SERVICE)
    ctx.set(REGISTRY_SERVICE, registry)
    ctx.provide(MOUNT_SERVICE)
    ctx.set(MOUNT_SERVICE, { add: (one: RegisteredAdapter) => added.push(one) })
    const adapter = makeAdapterPlugin({
      name: 'dsbot-channel/x-probe',
      kind: 'x-probe',
      factory: unusedFactory,
      check: () => undefined,
    })
    const fork = await ctx.plugin(adapter.plugin, { channel: 'x:a', botName: 'bot-a', transport: {} })
    expect(added).toHaveLength(1)
    await expect(fork.dispose()).resolves.toBeUndefined()
  })

  test('J: a dispose that leaves a binding dangling warns instead of throwing', async () => {
    const ports = await freePortPair()
    const peer = await recorder(ports[1])
    const { ctx, warnings } = await harness({
      identity: { people: [{ id: 'alice', accounts: [{ kind: 'p2p', instance: 'p2p:a', accountId: 'u1' }] }] },
    })
    const adapter = await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a', ports[0], 'p2p:b', 'bot-b', peer.port))
    await listening(ctx, 1)

    await expect(adapter.dispose()).resolves.toBeUndefined()
    await waitFor(
      () => warnings.some((line) => line.includes('names an instance of kind "p2p" that is mounted nowhere')),
      'the dangling binding to be reported',
    )
  })
})