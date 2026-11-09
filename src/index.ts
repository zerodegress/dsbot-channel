import { inject, name } from '@dsbot-channel/core'
import { applyWithSkill } from '@dsbot-channel/core/plugin.js'
import { REGISTRY_SERVICE } from '@dsbot-channel/core/adapter-registry.js'
import type { AdapterRegistry, RegisteredAdapter } from '@dsbot-channel/core/adapter-registry.js'
import { ConfigError } from '@dsbot-channel/core/config.js'

export * from '@dsbot-channel/core'
export { createWebhookAdapter, parseWebhookConfig, WebhookAdapter } from '@dsbot-channel/webhook'
export { classOf as webhookClassOf, mapWebhook } from '@dsbot-channel/webhook/mapping.js'
export { createMailAdapter, parseMailConfig, MailAdapter } from '@dsbot-channel/mail'
export { mapMail } from '@dsbot-channel/mail/mapping.js'
export { registryPlugin } from './registry-plugin.js'

/** The context shape core's own types were built against, so the host's copy may differ. */
type Ctx = Parameters<typeof applyWithSkill>[0]

export const apply = (ctx: Ctx, raw: unknown): Promise<void> => {
  const profile = (raw ?? {}) as Record<string, unknown>
  const legacy = profile.adapters
  const rest = { ...profile }
  delete rest.adapters
  const fromList = Array.isArray(legacy) && legacy.length > 0
  if (fromList) {
    const registry = ctx.get(REGISTRY_SERVICE) as AdapterRegistry | undefined
    if (registry === undefined) {
      throw new ConfigError('dsbot-channel found no adapter registry: mount "dsbot-channel/registry" before "dsbot-channel"', ['adapters'])
    }
    legacy.forEach((one, index) => {
      const item = (one ?? {}) as Record<string, unknown>
      const kind = typeof item.kind === 'string' ? item.kind : 'p2p'
      registry.addInstance({
        ...(item as unknown as RegisteredAdapter),
        kind,
        source: `adapters[${index}]`,
      })
    })
  }
  return applyWithSkill(
    ctx,
    rest,
    new URL('../assets/skill.md', import.meta.url),
    fromList ? { legacy: true } : {},
  )
}
export const plugin = { name, inject, apply }
export default plugin
