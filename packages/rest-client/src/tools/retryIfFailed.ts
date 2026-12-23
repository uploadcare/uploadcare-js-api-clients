import { delay, retrier } from '@uploadcare/api-client-utils'
import { checkCancellation } from './requestCancellation'
import { RestClientError } from './RestClientError'

const THROTTLED_STATUS = 429
const DEFAULT_RETRY_AFTER_TIMEOUT = 15000
const DEFAULT_NETWORK_ERROR_TIMEOUT = 1000

function getTimeoutFromThrottledRequest(response: Response): number {
  const { headers } = response
  if (!headers || !headers.get('retry-after')) {
    return DEFAULT_RETRY_AFTER_TIMEOUT
  }
  const seconds = parseInt(headers.get('retry-after') as string, 10)
  if (!Number.isFinite(seconds)) {
    return DEFAULT_RETRY_AFTER_TIMEOUT
  }
  return seconds * 1000
}

export function retryIfFailed(
  fn: () => Promise<Response>,
  options: {
    retryThrottledRequestMaxTimes: number
    retryNetworkErrorMaxTimes: number
    signal?: AbortSignal
  }
): Promise<Response> {
  const { signal } = options
  return retrier(({ attempt, retry }) => {
    checkCancellation(signal)
    const retryAfter = async (ms: number) => {
      if (!signal) return retry(ms)

      // The retrier's own delay cannot be cancelled. Wait here instead.
      await delay(ms, signal)
      checkCancellation(signal)
      return retry(0)
    }

    return fn()
      .then(async (response) => {
        if (response.status !== THROTTLED_STATUS) {
          return response
        }
        if (attempt < options.retryThrottledRequestMaxTimes) {
          return retryAfter(getTimeoutFromThrottledRequest(response))
        }
        const json = await response.json()
        const { detail } = json
        throw new RestClientError(detail, { response })
      })
      .catch((error) => {
        checkCancellation(signal)
        if (attempt < options.retryNetworkErrorMaxTimes) {
          return retryAfter((attempt + 1) * DEFAULT_NETWORK_ERROR_TIMEOUT)
        }

        throw error
      })
  })
}
