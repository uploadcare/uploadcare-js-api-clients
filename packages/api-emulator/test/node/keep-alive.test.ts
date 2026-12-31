import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setupServer } from 'msw/node'
import { resetSession } from '../../src/index.js'
import { emulatorHandlers } from '../../src/msw.js'
import { setupEmulator } from '../../src/node.js'

/**
 * A client that sends `Connection: close`, as node-fetch does, and then reuses
 * its agent. The emulated hosts resolve to a server of the test's own, so a
 * request that gets past the emulator is counted instead of reaching the real
 * API.
 */
let connections = 0
const real = net.createServer((socket) => {
  connections += 1
  socket.on('error', () => {}).destroy()
})
beforeAll(
  () => new Promise<void>((done) => real.listen(0, '127.0.0.1', () => done()))
)
afterAll(() => new Promise((done) => real.close(done)))
beforeEach(() => {
  connections = 0
})

const lookup: net.LookupFunction = (_, { all }, callback) => {
  const address = '127.0.0.1'
  if (all) callback(null, [{ address, family: 4 }])
  else callback(null, address, 4)
}

const send = (
  agent: http.Agent,
  method: string,
  headers: http.OutgoingHttpHeaders = {}
) =>
  new Promise<number | undefined>((resolve, reject) => {
    const { port } = real.address() as AddressInfo
    http
      .request(
        `http://upload.uploadcare.com:${port}/info/`,
        { agent, headers, lookup, method },
        (response) => {
          response.resume().on('end', () => resolve(response.statusCode))
        }
      )
      .on('error', reject)
      .end()
  })

const expectNoLeak = async (
  method: string,
  status: number,
  connection = 'close'
) => {
  const agent = new http.Agent({ keepAlive: true })
  expect(await send(agent, method, { connection })).toBe(status)
  expect(await send(agent, 'GET')).toBe(403)
  expect(connections).toBe(0)
  agent.destroy()
}

const emulator = setupEmulator()
const server = setupServer(...emulatorHandlers())

describe.each<[string, () => unknown, () => unknown]>([
  ['./node', () => emulator.reset(), () => emulator.stop()],
  ['./msw', () => server.listen(), () => server.close()]
])('%s answers every request on a reused agent', (name, start, stop) => {
  beforeAll(async () => {
    await start()
  })
  beforeEach(() => resetSession())
  afterAll(() => stop())

  it.each([
    ['a 204', 204, {}],
    ['a 304', 304, {}],
    ['an answer with a length', 200, { 'content-length': '0' }]
  ])('after %s', async (_, status, headers) => {
    resetSession().on(
      'DELETE /info/',
      () => new Response(null, { status, headers })
    )
    await expectNoLeak('DELETE', status)
    await expectNoLeak('DELETE', status, 'close, foo')
  })

  it('leaves a scenario the Connection header it sets', async () => {
    resetSession().on(
      'GET /info/',
      () => new Response('x', { headers: { connection: 'keep-alive' } })
    )
    const agent = new http.Agent()
    const connection = await new Promise((resolve, reject) => {
      http
        .get(
          'http://upload.uploadcare.com/info/',
          { agent, headers: { connection: 'close' } },
          (response) => {
            response.resume().on('end', () => {
              resolve(response.headers.connection)
            })
          }
        )
        .on('error', reject)
    })
    expect(connection).toBe('keep-alive')
  })

  it.runIf(name === './node')('after a preflight', () =>
    expectNoLeak('OPTIONS', 204)
  )
})
