import { handle } from './handle.js'
import * as store from './state/store.js'

export {
  mintAuthToken,
  SIGNED_UPLOADS_PUBLIC_KEY,
  SIGNED_UPLOADS_SECRET_KEY,
  type MintAuthTokenOptions
} from './apis/upload/auth.js'

export {
  ADAPTIVE_IMAGE_UUID,
  BUNDLE_IMAGE_UUID,
  DEMO_FILES,
  DEMO_IMAGE_UUID,
  EDITOR_IMAGE_UUID,
  SESSION_HEADER
} from './state/store.js'
export type { StoredFile, StoredImage, TelemetryEvent } from './state/store.js'
export { handle }
export { resetSession, sessionOf } from './session.js'
export type { EmulatorSession, SessionView } from './session.js'
export type {
  DerivativeFailureCode,
  PresetArgs,
  PresetArgsOf,
  PresetName
} from './presets.js'
export type {
  ScenarioContext,
  ScenarioHandler,
  ScenarioMatch,
  ScenarioOptions
} from './core/scenarios.js'

export type CreateFetchOptions = {
  /**
   * Sent as `SESSION_HEADER` on every request; the `'default'` session
   * otherwise.
   */
  session?: string
}

/**
 * A `fetch` the emulator answers, in-process, for code that takes an injectable
 * one. Like `fetch`, it rejects with the signal's reason when the signal is
 * aborted, before or during the request, and with a `TypeError` on a network
 * error: a request no route answers, or a dropped connection
 * (`Response.error()`).
 */
export const createFetch =
  ({ session }: CreateFetchOptions = {}) =>
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    request.signal.throwIfAborted()
    if (session !== undefined)
      request.headers.set(store.SESSION_HEADER, session)
    const { signal } = request
    let onAbort: () => void
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    const response = await Promise.race([handle(request), aborted]).finally(
      () => signal.removeEventListener('abort', onAbort)
    )
    if (!response)
      throw new TypeError(
        `@uploadcare/api-emulator does not implement ${request.method} ${request.url}`
      )
    if (response.type === 'error')
      throw new TypeError(
        `@uploadcare/api-emulator dropped ${request.method} ${request.url}`
      )
    return response
  }
