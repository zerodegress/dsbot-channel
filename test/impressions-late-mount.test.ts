import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import corePlugin from '@dsbot-channel/core'
import { registryPlugin } from '@dsbot-channel/core/registry.js'
import { registryPlugin as rootRegistryPlugin } from '@meta/registry-plugin.js'
import onebotPlugin from '@dsbot-channel/onebot'
import p2pPlugin from '@dsbot-channel/p2p'
import entry from 'dsbot-channel'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { sendToPeer } from '@dsbot-channel/p2p/p2p-send.js'
import { freePortPair } from './ports.js'
import { waitFor } from './wait.js'

const REF = 'impressions-late-secret'
const credentials = staticCredentials({ [REF]: 'shared-value' })
const GROUP_KEY = 'group:12345'
const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })))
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

async function memoryFile(): Promise<{ root: string; dir: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsbot-impressions-late-'))
  roots.push(root)
  const file = join(root, 'memory.md')
  await writeFile(file, '- alice likes tea\n')
  return { root, dir: join(root, 'notes'), file }
}

function importBlock(root: { dir: string; file: string }, channel: string): Record<string, unknown> {
  return { dir: root.dir, import: { path: root.file, as: { groupKey: `${channel}|${GROUP_KEY}` } } }
}

async function gateway(impressions: unknown): Promise<{ ctx: Context; sessions: StubSessions; warnings: string[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  const warnings = captureWarnings(ctx)
  const sessions = new StubSessions()
  await ctx.plugin({
    name: 'impressions-late-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('sessionController')
      scope.set('sessionController', sessions)
      scope.provide('tools')
      scope.set('tools', { register: () => () => undefined })
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(corePlugin, { impressions })
  return { ctx, sessions, warnings }
}

function onebotConfig(channel: string): Record<string, unknown> {
  return {
    channel,
    botName: 'bot-a',
    transport: {
      protocol: 'http',
      selfId: '10001',
      listen: { host: '127.0.0.1', port: 0, path: '/onebot/event' },
      api: { url: 'http://127.0.0.1:1', timeoutMs: 100 },
    },
  }
}

function p2pConfig(port: number, peerPort: number): Record<string, unknown> {
  return {
    channel: 'p2p:a',
    botName: 'bot-b',
    transport: {
      peers: [{ instance: 'p2p:b', secret: REF, url: `http://127.0.0.1:${peerPort}` }],
      listen: { host: '127.0.0.1', port },
    },
  }
}

async function listening(ctx: Context, count: number): Promise<void> {
  await waitFor(
    () => {
      const snapshot = (ctx.get('dsbot-channel.status') as { snapshot(): StatusSnapshot }).snapshot()
      return snapshot.adapters.length === count && snapshot.adapters.every((one) => one.health?.listenState === 'listening')
    },
    `${count} adapters to listen`,
  )
}

async function deliver(port: number): Promise<void> {
  await sendToPeer({
    peer: { instance: 'p2p:b', secret: REF, url: `http://127.0.0.1:${port}` },
    credentials,
    to: 'bot-b',
    body: 'ping-import',
    eventId: 'evt-import',
    sender: 'bot-b',
    instance: 'p2p:b',
  })
}

describe('an impressions import naming a channel that mounts later', () => {
  test('runs the import once the channel mounts after the gateway', async () => {
    const root = await memoryFile()
    const { ctx, warnings } = await gateway(importBlock(root, 'onebot:qq'))
    await ctx.plugin(onebotPlugin, onebotConfig('onebot:qq'))
    await listening(ctx, 1)
    await waitFor(
      () => warnings.some((line) => line.includes('imported 1 impressions into bot "bot-a"')),
      'the import to run after the late mount',
    )
    expect(warnings.some((line) => line.includes('names an unmounted channel'))).toBe(false)
  })

  test('leaves the first request without a turn when the channel never mounts', async () => {
    const root = await memoryFile()
    const ports = await freePortPair()
    const { ctx, sessions, warnings } = await gateway(importBlock(root, 'onebot:missing'))
    await ctx.plugin(onebotPlugin, onebotConfig('onebot:qq'))
    await ctx.plugin(p2pPlugin, p2pConfig(ports[0], ports[1]))
    await listening(ctx, 2)

    await deliver(ports[0])
    await waitFor(
      () => warnings.some((line) => line.includes('impressions.import.as names an unmounted channel: onebot:missing')),
      'the unmounted channel to be reported',
    )
    expect(sessions.prompted).toEqual([])
    expect(warnings.some((line) => line.includes('imported'))).toBe(false)
  })

  test('is still refused at mount time on the old adapters list', async () => {
    const root = await memoryFile()
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin({
      name: 'impressions-legacy-services',
      apply(scope: Context) {
        scope.provide('credentials')
        scope.set('credentials', credentials)
        scope.provide('sessionController')
        scope.set('sessionController', new StubSessions())
        scope.provide('tools')
        scope.set('tools', { register: () => () => undefined })
      },
    })
    await ctx.plugin(rootRegistryPlugin)
    const failure = await ctx
      .plugin(entry, {
        impressions: importBlock(root, 'onebot:missing'),
        adapters: [{ kind: 'onebot', ...onebotConfig('onebot:qq') }],
      })
      .then(
        () => 'mounted',
        (error: Error) => error.message,
      )
    expect(failure).toMatch(/impressions.import.as names an unmounted channel: onebot:missing/)
  })
})
