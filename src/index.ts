import type { Context } from '@deepseek-ai/cordis'
import { inject, name } from '@dsbot-channel/core'
import { applyWithSkill } from '@dsbot-channel/core/plugin.js'

export * from '@dsbot-channel/core'
export { createWebhookAdapter, parseWebhookConfig, WebhookAdapter } from '@dsbot-channel/webhook'
export { classOf as webhookClassOf, mapWebhook } from '@dsbot-channel/webhook/mapping.js'
export { createMailAdapter, parseMailConfig, MailAdapter } from '@dsbot-channel/mail'
export { mapMail } from '@dsbot-channel/mail/mapping.js'
export { registryPlugin } from './registry-plugin.js'

export const apply = (ctx: Context, raw: unknown): Promise<void> =>
  applyWithSkill(ctx, raw, new URL('../assets/skill.md', import.meta.url))
export const plugin = { name, inject, apply }
export default plugin
