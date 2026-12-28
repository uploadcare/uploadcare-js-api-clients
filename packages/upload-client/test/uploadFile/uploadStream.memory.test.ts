import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 60000 })

const MB = 1024 * 1024
const SIZE = 200 * MB
const PART = 5 * MB
const uuid = '11111111-1111-4111-8111-111111111111'

/** Answers like the Upload API and throws the bytes away. */
const received = new Map<string, number>()
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? '', 'http://localhost')
  const [, id = '', step] = pathname.split('/')
  let bytes = 0
  for await (const chunk of request) bytes += chunk.length
  if (step === 'part') received.set(id, (received.get(id) ?? 0) + bytes)

  const { port } = server.address() as AddressInfo
  const parts = Array.from(
    { length: SIZE / PART },
    () => `http://127.0.0.1:${port}/${id}/part/`
  )
  response.end(
    JSON.stringify(
      pathname.endsWith('/multipart/start/')
        ? { uuid, parts }
        : { uuid, is_ready: true }
    )
  )
})
let dir: string

/** The most of the file that one upload held in memory, in MB. */
const measure = async (source: string): Promise<number> => {
  const { port } = server.address() as AddressInfo
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--expose-gc',
    '--no-deprecation',
    '--import',
    'tsx',
    fileURLToPath(new URL('./_memoryClient.ts', import.meta.url)),
    source,
    `http://127.0.0.1:${port}/${source}`,
    join(dir, 'file'),
    String(SIZE)
  ])
  expect(received.get(source)).toBe(SIZE)
  return Number(stdout) / MB
}

describe('memory used by an upload of 200 MB', () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'upload-stream-memory-'))
    const file = await open(join(dir, 'file'), 'w')
    await file.truncate(SIZE)
    await file.close()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  })

  afterAll(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })

  // Shows that the measurement notices a file held in memory.
  it.concurrent('should be the whole file for a buffer', async () => {
    expect(await measure('buffer')).toBeGreaterThanOrEqual(200)
  })

  // Measured: 20 to 60 MB. A part that isn't let go makes it 200 or more.
  it.concurrent.each(['known', 'unknown', 'disk'])(
    'should be a small part of the file for a stream: %s',
    async (source) => {
      expect(await measure(source)).toBeLessThan(100)
    }
  )
})
