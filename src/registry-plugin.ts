import type { Context } from '@deepseek-ai/cordis'
import coreRegistry from '@dsbot-channel/core/registry.js'
import p2pPlugin from '@dsbot-channel/p2p'
import onebotPlugin from '@dsbot-channel/onebot'
import mailPlugin from '@dsbot-channel/mail'
import webhookPlugin from '@dsbot-channel/webhook'

/** The composition root for transports: the shared registry, then the plugins that fill it. */
export const registryPlugin = {
  name: 'dsbot-channel/registry',
  apply(ctx: Context): void {
    ctx.plugin(coreRegistry)
    for (const plugin of [p2pPlugin, onebotPlugin, mailPlugin, webhookPlugin]) ctx.plugin(plugin)
  },
}

export default registryPlugin
