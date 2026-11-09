import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import entry from 'dsbot-channel'
import { registryPlugin } from '@meta/registry-plugin.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'

const TOOLS = [
  'send_text',
  'send_image',
  'send_file',
  'send_voice',
  'read_history',
  'no_reply',
  'decline',
  'impression_put',
  'impression_get',
  'impression_forget',
]

interface Mounted {
  ctx: Context
  tools: {
    schemas(): { name: string }[]
    get(name: string): { execute: (args: unknown, exec: unknown) => Promise<unknown> } | undefined
  }
  deliveries: number
}

const roots: string[] = []
const servers: { close: (callback: () => void) => void }[] = []

afterEach(async () => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
})

function parse(value: unknown): Record<string, unknown> {
  return JSON.parse(String(value)) as Record<string, unknown>
}

async function mount(): Promise<Mounted> {
  const deliveries: number[] = []
  const api = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      deliveries.push(1)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ messageId: 'm-1', duplicate: false }))
    })
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  servers.push(api)
  const apiPort = (api.address() as AddressInfo).port
  const dir = mkdtempSync(join(tmpdir(), 'dsbot-tools-table-'))
  roots.push(dir)

  const ctx = new Context()
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('systemPrompt')
      scope.set('systemPrompt', {
        tools: () => undefined,
        section: () => undefined,
        getSectionOrder: () => 0,
      })
      scope.provide('credentials')
      scope.set('credentials', staticCredentials({ 'peer-ref': 'peer-secret' }))
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: () => Promise.resolve({ accepted: true }),
      })
    },
  })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(registryPlugin)
  await ctx.plugin(entry, {
    impressions: { dir },
    adapters: [
      {
        kind: 'p2p',
        channel: 'p2p:b',
        botName: 'bot-b',
        policy: {},
        transport: {
          listen: { host: '127.0.0.1', port: 0 },
          peers: [{ instance: 'inst-a', secret: 'peer-ref', botName: 'bot-a', url: `http://127.0.0.1:${apiPort}` }],
        },
      },
    ],
  })
  return { ctx, tools: ctx.get('tools') as Mounted['tools'], deliveries: deliveries.length }
}

describe('the tool table a 0.6.0 profile sees', () => {
  test('registers the ten tools exactly once', async () => {
    const mounted = await mount()
    const names = mounted.tools.schemas().map((one) => one.name)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual([...TOOLS].sort())
    for (const name of TOOLS) expect(mounted.tools.get(name)).toBeDefined()
  })

  test('every tool is reachable and the reply tool really sends', async () => {
    const mounted = await mount()
    const send = mounted.tools.get('send_text')!
    const sent = parse(await send.execute({ text: 'hi', channel: 'p2p:b', target: 'inst-a' }, { agent: { id: 'session-1' } }))
    expect(sent).toMatchObject({ ok: true })

    const history = mounted.tools.get('read_history')!
    expect(
      parse(await history.execute({ channel: 'p2p:b', target: 'inst-a' }, { agent: { id: 'session-1' } })),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })

    const minimal: Record<string, unknown> = {
      send_image: { url: 'https://example.test/a.png', channel: 'p2p:b', target: 'inst-a' },
      send_file: { url: 'https://example.test/a.txt', name: 'a.txt', channel: 'p2p:b', target: 'inst-a' },
      send_voice: { url: 'https://example.test/a.amr', channel: 'p2p:b', target: 'inst-a' },
      no_reply: {},
      decline: { reason: 'policy' },
      impression_put: { text: 'a note', kind: 'fact' },
      impression_get: { scope: 'group' },
      impression_forget: { all: true },
    }
    for (const [name, args] of Object.entries(minimal)) {
      const tool = mounted.tools.get(name)!
      try {
        const value = parse(await tool.execute(args, { agent: { id: 'session-1' } }))
        expect(value).toHaveProperty('ok')
      } catch (error) {
        expect(String(error)).not.toMatch(/unknown tool/i)
      }
    }
  })
})
