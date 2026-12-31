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
      exclude: ['**/*.dev.ts']
    })
  ],
  build: {
    lib: {
      entry: resolve(__dirname, 'src/main.ts'),
      name: 'index',
      fileName: 'index'
    }
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  }
})
