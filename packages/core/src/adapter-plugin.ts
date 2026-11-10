import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { MOUNT_SERVICE, REGISTRY_SERVICE } from './adapter-registry.js'
import type { AdapterRegistry } from './adapter-registry.js'
import type { AdapterFactory, AdapterMount, RegisteredAdapter } from './adapter-registry.js'
import { ConfigError } from './config.js'
import { createWarn } from './warn.js'

/** The fields an adapter plugin's own `config` carries: everything `AdapterConfig` has except `kind`. */
export const AdapterPluginConfig = Schema.object({
  channel: Schema.string(),
  botName: Schema.string(),
  anchor: Schema.string(),
  session: Schema.string(),
  model: Schema.string(),
  reply: Schema.any(),
  turn: Schema.any(),
  delivery: Schema.any(),
  policy: Schema.any(),
  pipeline: Schema.any(),
  events: Schema.any(),
  status: Schema.boolean(),
  transport: Schema.any(),
})

export interface AdapterPluginSpec {
  name: string
  kind: string
  factory: AdapterFactory
  check(mount: AdapterMount): unknown
}

export function makeAdapterPlugin(spec: AdapterPluginSpec) {
  const apply = (ctx: Context, config?: Record<string, unknown>): void => {
    const registry = ctx.get(REGISTRY_SERVICE) as AdapterRegistry | undefined
    if (registry === undefined) {
      throw new ConfigError(`${spec.name} needs the registry from @dsbot-channel/core; mount its registry plugin first`, [])
    }
    if (!registry.has(spec.kind)) registry.builtin(spec.kind, spec.factory)
    const channel = config?.channel
    if (typeof channel !== 'string' || channel.length === 0) {
      createWarn(ctx)(`${spec.name} mounted without a channel: no adapter instance; write it under this plugin's config`)
      return
    }
    const botName = config?.botName
    if (typeof botName !== 'string' || botName.length === 0) {
      throw new ConfigError(`${spec.name}: config.botName must be a non-empty string`, ['botName'])
    }
    const transport = (config?.transport ?? {}) as Record<string, unknown>
    spec.check({ kind: spec.kind, channel, botName, transport })
    const instance: RegisteredAdapter = {
      ...(config as unknown as RegisteredAdapter),
      kind: spec.kind,
      channel,
      botName,
      transport,
      source: `${spec.name} plugin`,
    }
    const mount = ctx.get(MOUNT_SERVICE) as
      | {
          add(one: RegisteredAdapter): void
          remove?(channel: string, source?: string): Promise<void> | void
        }
      | undefined
    if (mount === undefined) {
      registry.addInstance(instance)
      return
    }
    mount.add(instance)
    const remove = mount.remove
    if (remove === undefined) return
    // A reload disposes this plugin first, so the instance leaves the gateway before it is applied again.
    ctx.effect(
      () => () => Promise.resolve(remove.call(mount, instance.channel, instance.source)).catch(() => undefined),
      `${spec.name}: adapter instance`,
    )
  }
  const plugin = { name: spec.name, inject: [REGISTRY_SERVICE], Config: AdapterPluginConfig, apply }
  return { Config: AdapterPluginConfig, apply, plugin }
}
