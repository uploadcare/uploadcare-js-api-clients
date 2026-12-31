import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { msw } from 'msw/vite'

/**
 * `test/emulator`, against `@uploadcare/api-emulator` (`npm test`). Build both
 * packages first: Chromium gets this one's bundle. `vitest.config.ts` has the
 * tests that need the real REST API.
 */
export default defineConfig({
  test: {
    include: ['test/emulator/**/*.test.ts'],
    projects: [
      { extends: true, test: { name: 'node', environment: 'node' } },
      {
        extends: true,
        // Serves `/mockServiceWorker.js`, which `setupEmulator` registers.
        plugins: [msw({ mode: 'worker-only' })],
        // Discovered late otherwise, which reloads the page mid-run.
        optimizeDeps: {
          include: ['@mswjs/interceptors/XMLHttpRequest', 'blueimp-md5']
        },
        resolve: {
          alias: [
            // The built bundle: `src/index.ts` re-exports types without saying
            // so, which only a whole-program build can tell apart.
            {
              find: /^\.\.\/\.\.\/src\/index$/,
              replacement: fileURLToPath(
                new URL('dist/esm/index.browser.mjs', import.meta.url)
              )
            },
            { find: /\.node$/, replacement: '.browser' }
          ]
        },
        test: {
          name: 'chromium',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            screenshotFailures: false
          }
        }
      }
    ]
  }
})
