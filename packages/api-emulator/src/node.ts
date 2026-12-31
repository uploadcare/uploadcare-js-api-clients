import { ClientRequestInterceptor } from '@mswjs/interceptors/ClientRequest'
import { FetchInterceptor } from '@mswjs/interceptors/fetch'
import { HttpRequestInterceptor } from '@mswjs/interceptors/http'
import { freshConnections } from './core/dispatcher.js'
import { closing } from './core/responses.js'
import { resetSession } from './index.js'
import { answer, createPolicy } from './policy.js'
import type { Emulator, EmulatorOptions } from './policy.js'

export type { EmulatorOptions } from './policy.js'
/** `./node`'s name for {@link Emulator}. */
export type NodeEmulator = Emulator

/**
 * The Uploadcare emulator, in this Node process. It answers every HTTP request,
 * whichever way it is sent: the global `fetch`, or `node:http`/`node:https`,
 * which is how `@uploadcare/upload-client` sends in Node.
 *
 * A DOM test environment (happy-dom, jsdom) swaps the global `fetch` for its
 * own, which goes out over `node:http(s)` and enforces CORS like a browser: it
 * preflights a cross-origin request and checks the answer's
 * `access-control-allow-origin`. So, like `./listen`, this answers `OPTIONS`
 * itself (`handle()` has no `OPTIONS` route) and lets every origin read the
 * emulator's answers.
 *
 * One per process: both patch globals.
 */
export const setupEmulator = (options: EmulatorOptions = {}): NodeEmulator => {
  const { decide, passesThrough } = createPolicy(options)

  const start = () => {
    // The only one with a listener, so a request is answered and logged once: it
    // gets them all, from a `fetch` saved before the start too. The other two are
    // applied for what they patch: `fetch`'s errors, and `node:http`'s sockets.
    const everyRequest = new HttpRequestInterceptor()
    const interceptors = [
      everyRequest,
      new FetchInterceptor(),
      new ClientRequestInterceptor()
    ]
    everyRequest.on('request', async ({ request, controller }) => {
      const decision = decide(request)
      if (decision.kind === 'passthrough') return
      if (decision.kind === 'refuse')
        return controller.errorWith(decision.error)
      if (request.method === 'OPTIONS') {
        return controller.respondWith(
          closing(
            new Response(null, {
              status: 204,
              headers: {
                'access-control-allow-origin': '*',
                'access-control-allow-methods':
                  'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
                'access-control-allow-headers':
                  request.headers.get('access-control-request-headers') ?? '*',
                'access-control-max-age': '86400'
              }
            })
          )
        )
      }
      const response = await answer(request)
      if (!response)
        return controller.errorWith(new TypeError('Failed to fetch'))
      const headers = new Headers(response.headers)
      headers.set('access-control-allow-origin', '*')
      headers.set('access-control-expose-headers', '*')
      controller.respondWith(
        closing(
          new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers
          })
        )
      )
    })
    let useOldConnections: (() => void) | undefined
    const undo = () => {
      useOldConnections?.()
      for (const interceptor of interceptors) interceptor.dispose()
    }
    try {
      for (const interceptor of interceptors) interceptor.apply()
      useOldConnections = freshConnections(passesThrough)
    } catch (error) {
      // Another emulator or interceptor is there already: leave it alone.
      undo()
      throw error
    }
    return undo
  }

  let stopping: (() => void) | undefined

  return {
    async reset() {
      stopping ??= start()
      return resetSession()
    },
    async stop() {
      stopping?.()
      stopping = undefined
    }
  }
}
