import { getEventListeners, once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { CancelError } from '@uploadcare/api-client-utils'
import { expect, it, onTestFinished } from 'vitest'
import { fileInfo } from './api/file/fileInfo'

const file = { uuid: '00000000-0000-0000-0000-000000000000' }

async function localApi(handle: RequestListener) {
  const server = createServer(handle).listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })

  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP')
  return {
    apiBaseURL: `http://127.0.0.1:${address.port}`,
    authSchema: {
      publicKey: 'fixture',
      getHeaders: async (request: Request) => request.headers
    }
  }
}

it.each(['headers', 'body', 'backoff'])(
  'times out during %s without a second request',
  async (phase) => {
    let requests = 0
    let closed: Promise<unknown> | undefined
    const settings = await localApi((_req, res) => {
      requests++
      closed = once(res, 'close')
      if (phase === 'body') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{')
      } else if (phase === 'backoff') {
        res.writeHead(429, { 'Retry-After': '5' })
        res.end()
      }
    })
    await expect(
      fileInfo(file, { ...settings, timeout: 300 })
    ).rejects.toMatchObject({
      name: 'CancelError',
      message: 'Timed out'
    })
    expect(requests).toBe(1)
    // A promise race alone would leave the stalled connection open.
    await closed
  },
  3000
)

it('cancels a pending request even with a longer timeout configured', async () => {
  const controller = new AbortController()
  const settings = await localApi(() => controller.abort())

  await expect(
    fileInfo(file, { ...settings, timeout: 10000, signal: controller.signal })
  ).rejects.toThrow(CancelError)
}, 3000)

it('does not start a request if already cancelled', async () => {
  let requests = 0
  const settings = await localApi((_req, res) => {
    requests++
    res.end()
  })
  const controller = new AbortController()
  controller.abort()
  await expect(
    fileInfo(file, { ...settings, signal: controller.signal })
  ).rejects.toThrow(CancelError)
  expect(requests).toBe(0)
})

it('detaches the caller signal after reading the response', async () => {
  const { signal } = new AbortController()
  const settings = await localApi((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(file))
  })

  const result = await fileInfo(file, { ...settings, signal, timeout: 10000 })
  expect(result).toEqual(file)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
})
