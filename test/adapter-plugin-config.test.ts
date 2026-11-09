import { afterEach, describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import p2pPlugin from '@dsbot-channel/p2p'
import { registryPlugin } from '@meta/registry-plugin.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { waitFor } from './wait.js'

const REF = 'plugin-config-secret'
const credentials = staticCredentials({ [REF]: 'shared-value' })

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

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
      scope.provide('tools')
      scope.set('tools', { register: () => () => undefined })
    },
  })
}

function p2pConfig(channel: string, botName: string): Record<string, unknown> {
  return {
    channel,
    botName,
    transport: { peers: [{ instance: 'inst-b', secret: REF }], listen: { host: '127.0.0.1', port: 0 } },
  }
}

async function mountShell(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await services(ctx)
  await ctx.plugin(registryPlugin)
  await ctx.plugin(entry, {})
  return ctx
}

describe('an adapter plugin carries its own config', () => {
  test('two instances of one kind mount at once, each with its own channel', async () => {
    const ctx = await mountShell()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a'))
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:b', 'bot-b'))

    await waitFor(() => (ctx.get('dsbot-channel.peers') as unknown[]).length === 2, 'both p2p instances to mount')
    expect(ctx.get('dsbot-channel.peers')).toHaveLength(2)
  })

  test('a second instance on the same channel is refused, naming both sides', async () => {
    const ctx = await mountShell()
    await ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-a'))
    await expect(ctx.plugin(p2pPlugin, p2pConfig('p2p:a', 'bot-b'))).rejects.toThrow(
      /adapter_channel_duplicate: channel "p2p:a" is declared twice \(dsbot-channel\/p2p plugin and dsbot-channel\/p2p plugin\)/,
    )
  })

  test('a zero-instance gateway still provides its services and an empty peer list', async () => {
    const ctx = await mountShell()
    expect(ctx.get('dsbot-channel.peers')).toEqual([])
    expect(ctx.get('dsbot-channel.status')).toBeDefined()
  })

  test('the legacy list reports its two indices when one channel repeats', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await services(ctx)
    await ctx.plugin(registryPlugin)
    await expect(
      ctx.plugin(entry, {
        adapters: [p2pConfig('p2p:dup', 'bot-a'), p2pConfig('p2p:dup', 'bot-b')],
      }),
    ).rejects.toThrow(/adapter_channel_duplicate: channel "p2p:dup" is declared twice \(adapters\[0\] and adapters\[1\]\)/)
  })
})
