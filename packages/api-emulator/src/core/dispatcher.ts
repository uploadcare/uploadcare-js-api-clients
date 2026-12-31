/**
 * New connections for Node's `fetch` while the emulator answers it.
 *
 * `@mswjs/interceptors` sees a request when its connection opens, so one on a
 * connection `fetch` already had goes straight to the network. `fetch` takes its
 * connections from a dispatcher undici keeps under a registered symbol, so that
 * is swapped here, without a dependency on undici.
 */

type Dispatcher = {
  dispatch(options: { origin?: unknown }, handler: unknown): boolean
}

/** Node reads the second up to 24 and the first from 26; both can be set. */
const KEYS = ['undici.globalDispatcher.2', 'undici.globalDispatcher.1'].map(
  (name) => Symbol.for(name)
)

type Swap = { key: symbol; previous: Dispatcher; own: Dispatcher }

/**
 * Starts it, for every request but the ones `passesThrough` lets out: those stay
 * with the dispatcher that was there, its connections and its options. Answers
 * how to stop it.
 *
 * Only an `Agent`, Node's own or one like it, is swapped, and the wrapper undici
 * 8 puts around it for older versions. Any other kind (a `MockAgent`, a
 * `ProxyAgent`) does something its user wants.
 */
export const freshConnections = (passesThrough: (url: string) => boolean) => {
  const replacementOf = (previous: Dispatcher): Dispatcher | undefined => {
    const { name } = previous.constructor
    const [agent] = swaps
    if (name === 'Dispatcher1Wrapper' && agent)
      return Reflect.construct(previous.constructor, [agent.own])
    if (name !== 'Agent') return undefined
    const fresh: Dispatcher = Reflect.construct(previous.constructor, [])
    return {
      dispatch: (options, handler) =>
        (passesThrough(String(options.origin)) ? previous : fresh).dispatch(
          options,
          handler
        )
    }
  }

  const swaps: Swap[] = []
  for (const key of KEYS) {
    const previous: Dispatcher | undefined = Reflect.get(globalThis, key)
    const own = previous && replacementOf(previous)
    if (own) swaps.push({ key, previous, own })
  }
  // Not before all are made: making one can throw.
  for (const { key, own } of swaps) Reflect.set(globalThis, key, own)
  return () => {
    for (const { key, previous, own } of swaps)
      // Not if someone set another one since.
      if (Reflect.get(globalThis, key) === own)
        Reflect.set(globalThis, key, previous)
  }
}
