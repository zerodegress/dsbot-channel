import type { Context } from '@deepseek-ai/cordis'
import { AdapterRegistry, REGISTRY_SERVICE } from './adapter-registry.js'
import { createWarn } from './warn.js'

/** Provides the one adapter registry a context uses; every adapter plugin registers into it. */
export const registryPlugin = {
  name: 'dsbot-channel/registry',
  apply(ctx: Context): void {
    if (ctx.get(REGISTRY_SERVICE) !== undefined) {
      createWarn(ctx)('dsbot-channel: a registry already exists in this context; the second mount keeps the first')
      return
    }
    const registry = new AdapterRegistry()
    ctx.provide(REGISTRY_SERVICE)
    ctx.set(REGISTRY_SERVICE, registry)
  },
}

export default registryPlugin

export { AdapterRegistry, REGISTRY_SERVICE, defineAdapterPlugin } from './adapter-registry.js'
export type { AdapterFactory, AdapterMount, AdapterOptions } from './adapter-registry.js'
