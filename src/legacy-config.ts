import Schema from '@deepseek-ai/schemastery'
import { Config, adapterSchema } from '@dsbot-channel/core/plugin.js'

/** The compatibility shell's config: the gateway's global blocks plus the old adapter list. */
export const LegacyConfig = Schema.intersect([
  Config,
  Schema.object({ adapters: Schema.array(adapterSchema).default([]) }),
])
