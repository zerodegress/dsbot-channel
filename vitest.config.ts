import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const packages = fileURLToPath(new URL('./packages/', import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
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
