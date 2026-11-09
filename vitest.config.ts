import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('./', import.meta.url))
const packages = `${root}packages/`

export default defineConfig({
  resolve: {
    alias: [
      { find: /^dsbot-channel$/, replacement: `${root}src/index.ts` },
      { find: /^dsbot-channel\/legacy-config\.js$/, replacement: `${root}src/legacy-config.ts` },
      { find: /^@meta\/(.*)\.js$/, replacement: `${root}src/$1` },
      { find: /^@dsbot-channel\/(core|p2p|onebot|mail|webhook)$/, replacement: `${packages}$1/src/index.ts` },
      { find: /^@dsbot-channel\/(core|p2p|onebot|mail|webhook)\/(.*)\.js$/, replacement: `${packages}$1/src/$2` },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/setup-roster.ts'],
    typecheck: {
      enabled: true,
      include: ['test/**/*.test-d.ts'],
    },
  },
})
