import { CancelError } from '@uploadcare/api-client-utils'

export function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof CancelError
      ? signal.reason
      : new CancelError()
  }
}

export function requestCancellation(signal?: AbortSignal, timeout?: number) {
  checkCancellation(signal)
  if (timeout === undefined) {
    return { signal }
  }
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 2147483647) {
    throw new RangeError('Invalid request timeout in milliseconds')
  }
  if (timeout === 0) {
    throw new CancelError('Timed out')
  }

  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(
    () => controller.abort(new CancelError('Timed out')),
    timeout
  )

  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
}
