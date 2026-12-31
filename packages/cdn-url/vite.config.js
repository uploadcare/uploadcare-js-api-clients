import { existsSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import dts from 'vite-plugin-dts'

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * Terser beats esbuild by ~13% gzip on these bundles (measured on the `fluent`
 * entry: 4651 B → 4023 B). Only safe transforms are enabled — `unsafe*` buys
 * another ~1% and is not worth the risk. The pure annotations on the operation
 * creators are honored, so per-creator tree-shaking is unaffected.
 */
const terserOptions = {
  compress: { passes: 3, pure_getters: true },
  mangle: { toplevel: true },
  format: { comments: false }
}

/**
 * Rolldown marks calls to the `__DEV__`-only asserts pure, and terser drops
 * them but keeps the annotation (Vite forces `preserve_annotations` for ES
 * libraries), stranding it before a `}`. Rollup then warns about each one in
 * every consumer's build, so the strays are removed after minification.
 */
const dropStrandedPureAnnotations = {
  name: 'drop-stranded-pure-annotations',
  renderChunk: {
    order: 'post',
    handler: (code) =>
      code.replace(/(?:\/\* @__PURE__ \*\/\s*)+(?=[)\]},;]|$)/g, '')
  }
}

const typesDir = resolve(__dirname, 'dist/types')

/**
 * Node's ESM resolution wants a file extension on every relative import, in
 * declarations too: without one, `moduleResolution: nodenext` can't follow it
 * and the types turn into `any`. Bundling the declarations isn't an option
 * here: it drops base types of the chains in `fluent`, and gives `tiny` a
 * `ModifiersChain` of its own that doesn't fit the one of the main entry.
 */
const addExtensions = (filePath, content) => {
  const dir = resolve(__dirname, 'src', relative(typesDir, dirname(filePath)))

  return content.replace(
    /((?:from|import|module)\s*\(?\s*)(['"])(\.\.?(?:\/[^'"]*)?)\2/g,
    (match, before, quote, path) => {
      if (/\.[cm]?js$/.test(path)) return match

      const target = existsSync(resolve(dir, `${path}.ts`))
        ? `${path}.js`
        : `${path.replace(/\/$/, '')}/index.js`

      return `${before}${quote}${target}${quote}`
    }
  )
}

// The IIFE wrapper assigns the global as a top-level `var UCCdnUrl`, so the
// global name must be reserved or top-level mangling renames it away.
const iifeTerserOptions = {
  ...terserOptions,
  mangle: { toplevel: true, reserved: ['UCCdnUrl'] }
}

const entries = {
  index: resolve(__dirname, 'src/index.ts'),
  ops: resolve(__dirname, 'src/ops/index.ts'),
  video: resolve(__dirname, 'src/video/index.ts'),
  document: resolve(__dirname, 'src/document/index.ts'),
  gif2video: resolve(__dirname, 'src/gif2video/index.ts'),
  group: resolve(__dirname, 'src/group/index.ts'),
  proxy: resolve(__dirname, 'src/proxy/index.ts'),
  builder: resolve(__dirname, 'src/builder/index.ts'),
  fluent: resolve(__dirname, 'src/fluent/index.ts'),
  validate: resolve(__dirname, 'src/validate/index.ts'),
  tiny: resolve(__dirname, 'src/tiny/index.ts'),
  'cdn-base': resolve(__dirname, 'src/cdn-base/index.ts')
}

/**
 * Two bundle flavors from one source:
 * - `vite build --mode development` → dist/dev: readable, eager validation,
 *   runtime checks and descriptive errors (`__DEV__` = true)
 * - `vite build` (production) → dist/prod: minified, checks stripped by DCE
 *   (`__DEV__` = false)
 *
 * Types are emitted once (production pass) into dist/types.
 */
export default defineConfig(({ mode }) => {
  const isDev = mode === 'development'

  // Third flavor: a single-file IIFE global for <script>-tag usage.
  if (mode === 'iife') {
    return {
      define: { __DEV__: 'false' },
      build: {
        outDir: 'dist',
        emptyOutDir: false,
        minify: 'terser',
        terserOptions: iifeTerserOptions,
        lib: {
          entry: resolve(__dirname, 'src/iife.ts'),
          name: 'UCCdnUrl',
          formats: ['iife'],
          fileName: () => 'cdn-url.global.js'
        }
      }
    }
  }

  return {
    define: {
      __DEV__: JSON.stringify(isDev)
    },
    plugins: isDev
      ? []
      : [
          dropStrandedPureAnnotations,
          dts({
            outDirs: typesDir,
            insertTypesEntry: true,
            beforeWriteFile: (filePath, content) => ({
              content: addExtensions(filePath, content)
            }),
            // Only the library ships: no test configs, doc fixtures or the
            // IIFE wrapper, which has no types entry of its own.
            exclude: [
              'vitest.config.ts',
              'vitest.browser.config.ts',
              '**/*.test.ts',
              'src/docs-fixtures.ts',
              'src/iife.ts'
            ]
          })
        ],
    build: {
      outDir: isDev ? 'dist/dev' : 'dist/prod',
      emptyOutDir: true,
      minify: isDev ? false : 'terser',
      terserOptions,
      lib: {
        entry: entries,
        formats: ['es'],
        fileName: '[name]'
      },
      rolldownOptions: {
        // Rolldown keeps source comments in unminified output; the dev bundle
        // does not need them, and they would trip verify-bundles' markers.
        output: { comments: false },
        /**
         * Keep `@uploadcare/cname-prefix` an import rather than inlining it.
         * It ships `node` and browser builds behind export conditions — native
         * `node:crypto` on the server, `crypto.subtle` plus a portable digest in
         * a browser — and bundling it here would freeze one of those into the
         * published output, so every consumer would get whichever variant this
         * build machine resolved. Left external, the consumer's bundler or
         * runtime picks, and an app that also uses `upload-client` ships one copy
         * instead of two. The IIFE build above must stay self-contained, so it
         * keeps bundling it.
         */
        external: [/^@uploadcare\//]
      }
    }
  }
})
