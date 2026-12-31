import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi
} from 'vitest'
import { setupEmulator } from '../../src/node.js'

/**
 * Connections that were open before the emulator started, to a server of the
 * test's own on an emulated host: a request on one of them is a request to the
 * real API.
 */
let requests = 0
const real = http.createServer((_, response) => {
  requests += 1
  response.end('real')
})
let url = ''
beforeAll(async () => {
  await new Promise<void>((done) => real.listen(0, '127.0.0.1', () => done()))
  url = `http://127.0.0.1:${(real.address() as AddressInfo).port}/info/`
})
afterAll(() => {
  real.closeAllConnections()
  real.close()
})
beforeEach(async () => {
  expect(await read()).toBe('real')
  requests = 0
})

const read = async () => (await fetch(url)).text()

const started: ReturnType<typeof setupEmulator>[] = []
const setup = (options: Parameters<typeof setupEmulator>[0]) => {
  const emulator = setupEmulator(options)
  started.push(emulator)
  return emulator
}
const emulated = () => setup({ cdnHosts: ['127.0.0.1'] })
const REFUSED = 'pub_key is required.'

/** Where `fetch` keeps its dispatcher: `.1` up to Node 24, `.2` from 26. */
const registry = globalThis as unknown as Record<symbol, object | undefined>
const KEYS = ['undici.globalDispatcher.1', 'undici.globalDispatcher.2'].map(
  (name) => Symbol.for(name)
)
type Dispatcher = { dispatch(options: object, handler: unknown): boolean }
const dispatchers = () => KEYS.map((key) => registry[key])
const setAll = (dispatcher: object) => {
  for (const key of KEYS) if (registry[key]) registry[key] = dispatcher
}
let before: (object | undefined)[] = []
beforeEach(() => {
  before = dispatchers()
})
afterEach(async () => {
  for (const emulator of started.splice(0)) await emulator.stop()
  KEYS.forEach((key, index) => {
    if (registry[key]) registry[key] = before[index]
  })
})

it('answers fetch although it has a connection open, and gives it back', async () => {
  const emulator = emulated()

  for (let starts = 0; starts < 2; starts += 1) {
    await emulator.reset()
    await emulator.reset()
    expect(await read()).toBe(REFUSED)
    expect(requests).toBe(0)

    await emulator.stop()
    expect(dispatchers()).toEqual(before)
    expect(await read()).toBe('real')
    requests = 0
  }
})

it('answers a fetch that was saved before the start, and logs each request once', async () => {
  const saved = fetch
  const emulator = emulated()
  const session = await emulator.reset()

  const readSaved = async () => (await saved(url)).text()
  expect([await readSaved(), await readSaved(), await read()]).toEqual([
    REFUSED,
    REFUSED,
    REFUSED
  ])
  await new Promise((resolve, reject) => {
    http
      .get(url, (response) => response.resume().on('end', resolve))
      .on('error', reject)
  })
  expect(requests).toBe(0)
  expect(session.requests).toHaveLength(4)
})

it('swaps the wrapper undici 8 keeps for older versions too', async () => {
  /** Like undici's: under `.1`, for an `Agent` under `.2`. */
  class Dispatcher1Wrapper {
    readonly #dispatcher: Dispatcher
    constructor(dispatcher: Dispatcher) {
      this.#dispatcher = dispatcher
    }
    dispatch(options: object, handler: unknown) {
      return this.#dispatcher.dispatch(options, handler)
    }
  }
  const [legacy = Symbol(), current = Symbol()] = KEYS
  const agent = before.find(
    (each) => each?.constructor.name === 'Agent'
  ) as Dispatcher
  const wrapper = new Dispatcher1Wrapper(agent)
  registry[legacy] = wrapper
  registry[current] = agent

  const emulator = emulated()
  await emulator.reset()
  expect(registry[legacy]).toBeInstanceOf(Dispatcher1Wrapper)
  expect(registry[legacy]).not.toBe(wrapper)
  expect([await read(), await read()]).toEqual([REFUSED, REFUSED])
  expect(requests).toBe(0)

  await emulator.stop()
  expect(dispatchers()).toEqual([wrapper, agent])
  expect(registry[legacy]).toBe(wrapper)
  expect(registry[current]).toBe(agent)
})

it('answers node:http although its agent has a connection open', async () => {
  const agent = new http.Agent({ keepAlive: true })
  const get = () =>
    new Promise((resolve, reject) => {
      http
        .get(url, { agent }, (response) =>
          response.resume().on('end', () => resolve(response.statusCode))
        )
        .on('error', reject)
    })
  expect(await get()).toBe(200)
  requests = 0

  const emulator = emulated()
  await emulator.reset()
  expect(await get()).toBe(403)
  expect(requests).toBe(0)
  await emulator.stop()
  agent.destroy()
})

it('refuses a foreign host although fetch has a connection open', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const emulator = setup({})
  await emulator.reset()
  await expect(read()).rejects.toThrow(TypeError)
  expect(requests).toBe(0)
  await emulator.stop()
})

it('goes on when a second emulator is refused, which leaves nothing behind', async () => {
  const [first, second] = [emulated(), emulated()]
  const session = await first.reset()
  await expect(second.reset()).rejects.toThrow('already replaced')
  expect(await read()).toBe(REFUSED)
  expect(requests).toBe(0)
  expect(session.requests).toHaveLength(1)

  await first.stop()
  await second.stop()
  expect(dispatchers()).toEqual(before)
  expect(await read()).toBe('real')
})

it('leaves nothing behind when it cannot replace the dispatcher', async () => {
  const [legacy = Symbol(), current = Symbol()] = KEYS
  const agent = before.find((each) => each?.constructor.name === 'Agent')
  /** Of the user's own, and not to be made without its options. */
  class Agent {
    constructor(options?: object) {
      if (!options) throw new TypeError('no options')
    }
    dispatch() {
      return true
    }
  }
  const mine = new Agent({})
  registry[current] = agent
  registry[legacy] = mine

  await expect(emulated().reset()).rejects.toThrow('no options')
  expect(registry[current]).toBe(agent)
  expect(registry[legacy]).toBe(mine)
  registry[legacy] = before[0]
  expect(await read()).toBe('real')
})

it('sends what passes through to the dispatcher that was there', async () => {
  const seen: unknown[] = []
  /** Of the user's own, but an `Agent` like Node's. */
  class Agent {
    dispatch(options: { origin: unknown }, handler: unknown) {
      seen.push(options.origin)
      const [node] = before.filter(
        (each) => each?.constructor.name === 'Agent'
      ) as Agent[]
      return node?.dispatch(options, handler)
    }
  }
  const mine = new Agent()
  setAll(mine)

  const emulator = setup({ unhandled: 'passthrough' })
  await emulator.reset()
  expect(await read()).toBe('real')
  expect(seen).toHaveLength(1)
  await emulator.stop()
  expect(
    dispatchers()
      .filter(Boolean)
      .every((each) => each === mine)
  ).toBe(true)
})

it('leaves alone a dispatcher of another kind, and one set after the start', async () => {
  class MockAgent {
    dispatch() {
      return true
    }
  }
  const [mock, later] = [new MockAgent(), new MockAgent()]
  const current = () => dispatchers().find(Boolean)

  setAll(mock)
  const emulator = emulated()
  await emulator.reset()
  expect(current()).toBe(mock)
  await emulator.stop()

  setAll(before.find((each) => each?.constructor.name === 'Agent') ?? mock)
  await emulator.reset()
  setAll(later)
  await emulator.stop()
  expect(current()).toBe(later)
})
