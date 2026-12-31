/**
 * Type-checks the built declarations the way a strict Node.js project does:
 * `moduleResolution: nodenext` and no `skipLibCheck`. Declarations that import
 * each other without a file extension fail here. With `skipLibCheck` they turn
 * into `any` without a word, so a few exports are used on purpose too.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const usage = `
import { cdn } from '@uploadcare/cdn-url/fluent'
import { getPrefixedCdnBaseAsync } from '@uploadcare/cname-prefix'
import { TelemetryAPIService, type TelemetryRequest } from '@uploadcare/quality-insights'

const href: string = cdn.base('https://cdn.example.com').file('uuid').preview(800, 600).href
const base: Promise<string> = getPrefixedCdnBaseAsync('demopublickey', 'https://ucarecd.net')
void [href, base]

// @ts-expect-error is a string, and would pass as any
export const chain: number = cdn.base('https://cdn.example.com').file('uuid').preview().href
// @ts-expect-error is a class, and would pass as any
export const service: number = TelemetryAPIService
// @ts-expect-error is an object, and would pass as any
export const request: TelemetryRequest = 1
`

const root = resolve(import.meta.dirname, '..')
const packages = ['cname-prefix', 'cdn-url', 'quality-insights']

const specifiers = packages.flatMap((folder) => {
  const { name, exports } = JSON.parse(
    readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8')
  )
  return Object.keys(exports).map((path) => name + path.slice(1))
})

// Inside of the repo, so that the imports resolve to the workspaces.
const dir = mkdtempSync(join(root, 'node_modules', '.check-types-'))

try {
  writeFileSync(
    join(dir, 'index.mts'),
    specifiers
      .map((name, i) => `import * as m${i} from '${name}'\nvoid m${i}\n`)
      .join('') + usage
  )
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        lib: ['es2022', 'dom'],
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: []
      },
      files: ['index.mts']
    })
  )
  execFileSync('npx', ['tsc', '-p', dir], { cwd: root, stdio: 'inherit' })
  console.log(`Types are fine: ${specifiers.join(', ')}`)
} finally {
  rmSync(dir, { recursive: true })
}
