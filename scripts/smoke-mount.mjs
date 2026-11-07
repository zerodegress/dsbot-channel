import { Context } from '@deepseek-ai/cordis'
import entry, { registryPlugin } from '../dist/index.js'

const ctx = new Context()
await ctx.plugin({
  name: 'smoke-services',
  apply(scope) {
    scope.provide('credentials')
    scope.set('credentials', { resolve: async () => undefined })
    scope.provide('sessionController')
    scope.set('sessionController', { prompt: async () => ({ accepted: true }) })
  },
})

await ctx.plugin(registryPlugin)
const fork = await ctx.plugin(entry, { adapters: [] })
const pipeline = ctx.get('dsbot-channel.pipeline')
if (typeof pipeline?.pipelineFor !== 'function') {
  throw new Error('dsbot-channel mounted without providing dsbot-channel.pipeline')
}

await fork.dispose()
if (ctx.get('dsbot-channel.pipeline') !== undefined) {
  throw new Error('dsbot-channel.pipeline outlived its plugin')
}

console.log('dsbot-channel mounted and released with no adapters')
