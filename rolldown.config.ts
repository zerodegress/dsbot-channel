import { defineConfig } from 'rolldown'

export default defineConfig({
  input: {
    index: 'src/index.ts',
    registry: 'src/registry.ts',
    'system-one': 'src/system-one.ts',
    llm: 'src/llm.ts',
    'legacy-config': 'src/legacy-config.ts',
  },
  platform: 'node',
  output: {
    dir: 'dist',
    format: 'esm',
    sourcemap: process.env.SOURCE_MAP === '1',
  },
  external: [
    '@dsbot-channel/core',
    '@dsbot-channel/mail',
    '@dsbot-channel/onebot',
    '@dsbot-channel/p2p',
    '@dsbot-channel/webhook',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/schemastery',
    'ws',
    'imapflow',
    'nodemailer',
    /^node:/,
  ],
})
