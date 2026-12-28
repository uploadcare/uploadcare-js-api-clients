import { createReadStream, ReadStream } from 'node:fs'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CancelError } from '@uploadcare/api-client-utils'
import defaultSettings from '../defaultSettings'
import { isMultipart } from '../tools/isMultipart'
import { UploadcareFile } from '../tools/UploadcareFile'
import { NodeStream } from '../types'
import { DirectOptions, uploadDirect } from './uploadDirect'
import { uploadParts } from './uploadMultipart'

export type StreamOptions = DirectOptions & {
  /**
   * Exact size in bytes. Without it a large stream goes through a temporary
   * file, unless it comes from `fs.createReadStream()`.
   */
  fileSize?: number
  multipartMinFileSize?: number
  multipartChunkSize?: number
  maxConcurrentRequests?: number
}

export const isStream = (data: unknown): data is NodeStream =>
  !!data && typeof data === 'object' && Symbol.asyncIterator in data

/** Cuts a stream into pieces of `size` bytes; the last one can be shorter. */
async function* cut(
  stream: NodeStream,
  size: number
): AsyncGenerator<Buffer, undefined> {
  let pending: Uint8Array[] = []
  let length = 0

  for await (const data of stream) {
    let rest = typeof data === 'string' ? Buffer.from(data) : data
    while (length + rest.length >= size) {
      const piece = Buffer.concat([...pending, rest.subarray(0, size - length)])
      rest = rest.subarray(size - length)
      pending = []
      length = 0
      yield piece
    }
    if (rest.length) {
      pending.push(rest)
      length += rest.length
    }
  }

  if (length) {
    yield Buffer.concat(pending)
  }
}

async function* readAll(
  reader: ReadableStreamDefaultReader<Uint8Array>
): AsyncGenerator<Uint8Array, undefined> {
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    yield value
  }
}

/**
 * Reads a stream piece by piece. Calls can overlap: a generator answers them in
 * order. A canceled read rejects at once, even when the stream is stalled.
 */
const createReader = (
  stream: NodeStream,
  size: number,
  signal?: AbortSignal
) => {
  // Only the reader of a web stream can cancel it while a read is in progress.
  const webReader =
    'getReader' in stream
      ? (stream as unknown as ReadableStream<Uint8Array>).getReader()
      : undefined
  const pieces = cut(webReader ? readAll(webReader) : stream, size)

  return {
    read: () =>
      new Promise<Buffer | undefined>((resolve, reject) => {
        const cancel = () => reject(new CancelError())
        // Removed after each read. A listener left behind, or a race against one
        // promise for the whole upload, would keep every piece in memory.
        signal?.addEventListener('abort', cancel, { once: true })
        pieces
          .next()
          .then(({ value }) => resolve(value), reject)
          .finally(() => signal?.removeEventListener('abort', cancel))
        if (signal?.aborted) cancel()
      }),
    close: () => {
      // `return()` waits for a read in progress, `destroy()` ends it.
      if ('destroy' in stream && typeof stream.destroy === 'function') {
        stream.destroy()
      }
      webReader?.cancel().catch(() => undefined)
      pieces.return(undefined).catch(() => undefined)
    }
  }
}

/** The size of a `fs.createReadStream()` stream, if it can be known. */
const getReadStreamSize = async (
  stream: NodeStream
): Promise<number | undefined> => {
  if (
    !(stream instanceof ReadStream) ||
    // Made from a file descriptor, which can be in the middle of the file.
    !stream.path ||
    // Somebody took the beginning already.
    stream.bytesRead > 0 ||
    // Text has another length than the bytes on the disk.
    stream.readableEncoding
  ) {
    return undefined
  }

  // Set by Node.js, missing in its types.
  const { start = 0, end = Infinity } = stream as {
    start?: number
    end?: number
  }
  const file = await stat(stream.path).catch(() => undefined)
  if (!file?.isFile()) return undefined

  const size = Math.min(file.size, end + 1) - start
  // Files in /proc and the like claim to be empty.
  return size > 0 ? size : undefined
}

const createSizeError = (size: number) =>
  new Error(`The stream doesn't match its size of ${size} bytes`)

/** Uploads a stream, directly or in parts, depending on its size. Node.js only. */
export const uploadStream = async (
  stream: NodeStream,
  options: StreamOptions
): Promise<UploadcareFile> => {
  const {
    fileSize,
    signal,
    multipartMinFileSize = defaultSettings.multipartMinFileSize,
    multipartChunkSize = defaultSettings.multipartChunkSize
  } = options
  const { read, close } = createReader(stream, multipartChunkSize, signal)

  try {
    // Reading starts before anything else: until then nobody listens to the
    // stream, and an error in it would crash the process.
    const [first, size] = await Promise.all([
      read(),
      fileSize ?? getReadStreamSize(stream)
    ])

    if (size !== undefined && isMultipart(size, multipartMinFileSize)) {
      const getChunk = async (index: number): Promise<Buffer> => {
        const chunk = index === 0 ? first : await read()
        const left = size - index * multipartChunkSize
        if (
          chunk?.length !== Math.min(left, multipartChunkSize) ||
          (left <= multipartChunkSize && (await read()))
        ) {
          throw createSizeError(size)
        }
        return chunk
      }
      return await uploadParts(getChunk, size, options)
    }

    const head: Buffer[] = []
    let length = 0
    for (let piece = first; piece; piece = await read()) {
      head.push(piece)
      length += piece.length
      if (isMultipart(length, multipartMinFileSize)) break
    }

    if (fileSize !== undefined && fileSize !== length) {
      throw createSizeError(fileSize)
    }
    if (!isMultipart(length, multipartMinFileSize)) {
      return await uploadDirect(Buffer.concat(head), options)
    }

    // The API needs the exact size before the first part, so a large stream
    // has to end somewhere first.
    const dir = await mkdtemp(join(tmpdir(), 'uploadcare-'))
    try {
      const path = join(dir, 'file')
      const file = await open(path, 'wx', 0o600)
      try {
        for (
          let piece = head.shift();
          piece;
          piece = head.shift() ?? (await read())
        ) {
          await file.writeFile(piece)
        }
      } finally {
        await file.close()
      }
      return await uploadStream(createReadStream(path), options)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } finally {
    close()
  }
}
