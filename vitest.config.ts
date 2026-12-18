import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Tests and the demo run in Node, so point the Workers runtime module at a tiny stub.
      'cloudflare:workers': resolve(import.meta.dirname, 'test/stubs/cloudflare-workers.ts'),
    },
  },
  ssr: { noExternal: ['@cloudflare/workers-oauth-provider'] },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } },
  },
});
