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

/** Node reads the first up to 24 and the second from 26; both can be set. */
const KEYS = ['undici.globalDispatcher.1', 'undici.globalDispatcher.2'].map(
  (name) => Symbol.for(name)
)
/**
 * Starts it, for every request but the ones `passesThrough` lets out: those stay
 * with the dispatcher that was there, its connections and its options. Answers
 * how to stop it.
 *
 * Only an `Agent`, Node's own or one like it, is swapped. Any other kind (a
 * `MockAgent`, a `ProxyAgent`) does something its user wants.
 */
export const freshConnections = (passesThrough: (url: string) => boolean) => {
  const swapped = KEYS.flatMap((key) => {
    const previous: Dispatcher | undefined = Reflect.get(globalThis, key)
    if (previous?.constructor.name !== 'Agent') return []
    const fresh: Dispatcher = Reflect.construct(previous.constructor, [])
    const own: Dispatcher = {
      dispatch: (options, handler) =>
        (passesThrough(String(options.origin)) ? previous : fresh).dispatch(
          options,
          handler
        )
    }
    Reflect.set(globalThis, key, own)
    return [{ key, previous, own }]
  })
  return () => {
    for (const { key, previous, own } of swapped)
      // Not if someone set another one since.
      if (Reflect.get(globalThis, key) === own)
        Reflect.set(globalThis, key, previous)
  }
}
