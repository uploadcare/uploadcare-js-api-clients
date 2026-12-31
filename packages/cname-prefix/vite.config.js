import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'

const __dirname = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [
    dts({
      // Flatten each entry's types into one file. Unbundled declarations
      // import each other without a file extension, which Node's ESM
      // resolution rejects.
      bundleTypes: true,
      // Only `src`, with Node's types. The default config brings Vitest's
      // declarations along, and they would end up in the bundle.
      tsconfigPath: resolve(__dirname, 'tsconfig.build.json')
    })
  ],
  build: {
    lib: {
      entry: {
        index: resolve(__dirname, 'src/index.ts'),
        async: resolve(__dirname, 'src/async/index.ts'),
        sync: resolve(__dirname, 'src/sync/index.ts'),
        // The `node` export condition resolves to these: same API, Node's
        // native SHA-256, so the portable implementation never reaches a server
        // bundle.
        'node/index': resolve(__dirname, 'src/node/index.ts'),
        'node/async': resolve(__dirname, 'src/node/async.ts'),
        'node/sync': resolve(__dirname, 'src/node/sync.ts')
      },
      fileName: '[name]'
    },
    rolldownOptions: {
      // Keep `node:crypto` a runtime import rather than trying to bundle it.
      external: ['node:crypto']
    }
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  }
})
