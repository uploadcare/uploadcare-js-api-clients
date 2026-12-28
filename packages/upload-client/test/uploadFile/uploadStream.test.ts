import { randomBytes } from 'node:crypto'
import { getEventListeners, once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { resetSession, type EmulatorSession } from '@uploadcare/api-emulator'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi
} from 'vitest'
import { defaultSettings } from '../../src/defaultSettings'
import UploadClient from '../../src/UploadClient'
import { uploadFile, uploadStream } from '../../src'
import * as factory from '../_fixtureFactory'
import { assertComputableProgress, getSettingsForTesting } from '../_helpers'

const MB = 1024 * 1024
const small = randomBytes(300_001)
const large = randomBytes(12 * MB + 1)

const PART = 'PUT /multipart/upload/:uuid/original'

/** Pieces that line up with neither the parts nor each other. */
function* pieces(data: Buffer): Generator<Buffer> {
  for (let start = 0, size = 1000; start < data.length; start += size) {
    if (start > 0) size = 99_991
    yield data.subarray(start, start + size)
  }
}

const nodeStream = (data: Buffer): Readable => Readable.from(pieces(data))

/** Delivers `data` and then neither ends nor fails. */
const stalledStream = (data: Buffer): Readable => {
  const stream = new Readable({ read: () => undefined })
  stream.push(data)
  return stream
}

// The emulator is in this process, so there is nothing to look into when the
// suite runs against the real API.
describe.skipIf(process.env.TEST_ENV === 'production')('uploadStream', () => {
  const settings = {
    ...getSettingsForTesting({ publicKey: factory.publicKey('image') }),
    fileName: 'file.bin'
  }
  let session: EmulatorSession
  let temp: string

  /** Every upload gets its own temporary folder, to see what is left there. */
  beforeEach(async () => {
    session = resetSession()
    temp = await mkdtemp(join(tmpdir(), 'upload-stream-test-'))
    vi.stubEnv('TMPDIR', temp)
  })

  afterEach(async () => {
    const left = await readdir(temp)
    vi.unstubAllEnvs()
    await rm(temp, { recursive: true, force: true })
    expect(left, 'temporary files left behind').toEqual([])
  })

  const expectUploaded = (uuid: string, data: Buffer): void => {
    const file = session.files.get(uuid)
    expect(file?.name).toBe('file.bin')
    // `toEqual` on megabytes takes seconds.
    expect(Buffer.compare(Buffer.from(file?.bytes ?? []), data)).toBe(0)
  }

  const countRequests = (path: string): number =>
    session.requests.filter(({ url }) => new URL(url).pathname === path).length

  /** What the temporary folder holds while the parts are being sent. */
  const watchTemp = (): string[] => {
    const seen: string[] = []
    session.on(PART, async () => {
      seen.push(...(await readdir(temp)))
      return undefined
    })
    return seen
  }

  const file = async (data: Buffer): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), '../upload-stream-source-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'source')
    await writeFile(path, data)
    return path
  }

  describe('with a known size', () => {
    it('should upload a small stream directly', async () => {
      const { uuid } = await uploadFile(nodeStream(small), {
        ...settings,
        fileSize: small.length
      })

      expectUploaded(uuid, small)
      expect(countRequests('/multipart/start/')).toBe(0)
    })

    it('should upload a large stream in parts, without a temporary file', async () => {
      const seen = watchTemp()
      const { uuid } = await uploadFile(nodeStream(large), {
        ...settings,
        fileSize: large.length
      })

      expectUploaded(uuid, large)
      expect(countRequests('/base/')).toBe(0)
      expect(seen).toEqual([])
    })

    it('should send the same bytes again when a part is retried', async () => {
      const handler = vi.fn(() => Response.error())
      session.on(PART, handler, { times: 1 })

      const { uuid } = await uploadFile(nodeStream(large), {
        ...settings,
        fileSize: large.length,
        maxConcurrentRequests: 1
      })

      expect(handler).toHaveBeenCalledOnce()
      expectUploaded(uuid, large)
    })

    it.each([
      ['small', small, -1],
      ['small', small, 1],
      ['large', large, -1],
      ['large', large, 1],
      // The last part is full, so only the end of the stream tells.
      ['large', large.subarray(0, 10 * MB + 1), -1],
      ['small as large', small, 11 * MB],
      ['large as small', large, -11 * MB]
    ])(
      'should reject a %s stream whose size is wrong',
      async (_, data, difference) => {
        const stream = nodeStream(data)

        await expect(
          uploadFile(stream, {
            ...settings,
            fileSize: data.length + difference
          })
        ).rejects.toThrowError(
          `The stream doesn't match its size of ${data.length + difference} bytes`
        )
        expect(countRequests('/base/')).toBe(0)
        expect(countRequests('/multipart/complete/')).toBe(0)
        expect(stream.destroyed).toBe(true)
      }
    )
  })

  describe('with an unknown size', () => {
    it('should upload a small stream directly', async () => {
      const { uuid } = await uploadFile(nodeStream(small), settings)

      expectUploaded(uuid, small)
      expect(countRequests('/multipart/start/')).toBe(0)
    })

    it('should upload a large stream through a temporary file', async () => {
      const seen = watchTemp()
      const { uuid } = await uploadFile(nodeStream(large), settings)

      expectUploaded(uuid, large)
      expect(countRequests('/base/')).toBe(0)
      expect(seen).not.toEqual([])
    })

    it('should delete the temporary file when the upload fails', async () => {
      await expect(
        uploadFile(nodeStream(large), {
          ...settings,
          publicKey: factory.publicKey('invalid')
        })
      ).rejects.toMatchObject({ code: 'ProjectPublicKeyInvalidError' })
    })

    it('should delete the temporary file when the stream breaks', async () => {
      const stream = Readable.from(
        (function* () {
          yield* pieces(large)
          throw new Error('client went away')
        })()
      )

      await expect(uploadFile(stream, settings)).rejects.toThrowError(
        'client went away'
      )
      expect(session.requests).toEqual([])
    })
  })

  describe('from a file', () => {
    it('should read the size from the disk', async () => {
      const seen = watchTemp()
      const { uuid } = await uploadFile(
        createReadStream(await file(large)),
        settings
      )

      expectUploaded(uuid, large)
      expect(seen).toEqual([])
    })

    it.each([
      [{ start: 1 }, large.subarray(1)],
      // `end` is inclusive.
      [{ end: 11 * MB }, large.subarray(0, 11 * MB + 1)],
      [{ start: 5, end: 99 * MB }, large.subarray(5)],
      [{ start: 5, end: 9 }, large.subarray(5, 10)]
    ])('should respect the range %o', async (range, expected) => {
      const seen = watchTemp()
      const { uuid } = await uploadFile(
        createReadStream(await file(large), range),
        settings
      )

      expectUploaded(uuid, expected)
      expect(seen).toEqual([])
    })

    it('should not take the size from the disk for an encoded stream', async () => {
      const path = await file(large)
      const { uuid } = await uploadFile(
        createReadStream(path, { encoding: 'hex' }),
        settings
      )

      expectUploaded(uuid, Buffer.from(large.toString('hex')))
    })

    it('should not take the size from the disk after a part was read', async () => {
      const stream = createReadStream(await file(large))
      await once(stream, 'readable')
      const start = stream.read(10)
      const { uuid } = await uploadFile(stream, settings)

      expect(start).toEqual(large.subarray(0, 10))
      expectUploaded(uuid, large.subarray(10))
    })

    it('should reject when there is no such file', async () => {
      await expect(
        uploadFile(createReadStream(join(temp, 'missing')), settings)
      ).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('should accept a web stream', async () => {
    const { body } = new Response(large)
    if (!body) throw new Error('no body')
    const { uuid } = await uploadFile(body, {
      ...settings,
      fileSize: large.length
    })

    expectUploaded(uuid, large)
  })

  it('should accept a stream of strings', async () => {
    const { uuid } = await uploadFile(Readable.from(['żółw, ', '🐢']), settings)

    expectUploaded(uuid, Buffer.from('żółw, 🐢'))
  })

  it('should be exported on its own', async () => {
    const { uuid } = await uploadStream(nodeStream(large), settings)

    expectUploaded(uuid, large)
  })

  it('should work through `UploadClient`', async () => {
    const { uuid } = await new UploadClient(settings).uploadFile(
      nodeStream(small)
    )

    expectUploaded(uuid, small)
  })

  it('should use the default API address', async () => {
    const { baseURL, ...rest } = settings
    const original = defaultSettings.baseURL
    onTestFinished(() => {
      defaultSettings.baseURL = original
    })
    defaultSettings.baseURL = baseURL

    const { uuid } = await uploadFile(nodeStream(large), rest)

    expectUploaded(uuid, large)
  })

  // A listener left on the signal keeps its part in memory, so a large file
  // ends up there as a whole.
  it('should leave no listeners on the signal', async () => {
    const { signal } = new AbortController()
    await uploadFile(nodeStream(large), { ...settings, signal })

    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('should report progress', async () => {
    const onProgress = vi.fn()
    await uploadFile(nodeStream(large), {
      ...settings,
      fileSize: large.length,
      onProgress
    })

    assertComputableProgress(onProgress)
  })

  it.each([
    ['before reading', undefined, Buffer.alloc(0)],
    ['while collecting a small file', undefined, small],
    ['while writing the temporary file', undefined, large],
    ['while sending parts', large.length + 1, large]
  ])('should be cancelable %s', async (_, fileSize, data) => {
    const ctrl = new AbortController()
    const stream = stalledStream(data)
    const upload = uploadFile(stream, {
      ...settings,
      fileSize,
      signal: ctrl.signal
    })
    setTimeout(() => ctrl.abort(), 200)

    await expect(upload).rejects.toMatchObject({ isCancel: true })
    expect(stream.destroyed).toBe(true)
  })

  it('should cancel a stalled web stream', async () => {
    const ctrl = new AbortController()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(small),
      cancel
    })
    const upload = uploadFile(stream, { ...settings, signal: ctrl.signal })
    setTimeout(() => ctrl.abort(), 200)

    await expect(upload).rejects.toMatchObject({ isCancel: true })
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    expect(getEventListeners(ctrl.signal, 'abort')).toHaveLength(0)
  })

  it('should be cancelable in advance', async () => {
    const stream = nodeStream(small)
    const signal = AbortSignal.abort()

    await expect(
      uploadFile(stream, { ...settings, signal })
    ).rejects.toMatchObject({ isCancel: true })
    expect(stream.destroyed).toBe(true)
    expect(session.requests).toEqual([])
  })
})
