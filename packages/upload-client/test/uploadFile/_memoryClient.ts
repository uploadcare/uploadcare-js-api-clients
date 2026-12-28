/**
 * Uploads a large file in a process of its own and prints how much of it was in
 * memory at most. Run by `uploadStream.memory.test.ts`.
 */
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { uploadFile } from '../../src/uploadFile/uploadFile'

const [source, baseURL, path, size] = process.argv.slice(2) as [
  string,
  string,
  string,
  string
]
const fileSize = Number(size)

function* generate(): Generator<Buffer> {
  for (let sent = 0; sent < fileSize; sent += 65536) yield Buffer.alloc(65536)
}

const run = async (): Promise<void> => {
  let peak = 0
  // The collector runs first, so only what is still in use counts.
  const timer = setInterval(() => {
    global.gc?.()
    peak = Math.max(peak, process.memoryUsage().arrayBuffers)
  }, 25)

  const data = {
    buffer: () => readFile(path),
    disk: () => createReadStream(path),
    known: () => Readable.from(generate()),
    unknown: () => Readable.from(generate())
  }[source]
  if (!data) throw new Error(`Unknown source ${source}`)

  await uploadFile(await data(), {
    publicKey: 'demopublickey',
    baseURL,
    // A signal that outlives the requests must not keep the parts either.
    signal: new AbortController().signal,
    ...(source === 'known' && { fileSize })
  })
  clearInterval(timer)
  console.log(peak)
}

run()
