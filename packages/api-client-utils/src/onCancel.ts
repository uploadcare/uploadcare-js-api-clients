/**
 * Runs `callback` when `signal` aborts. Answers a function that stops waiting:
 * call it once the work is done, or the signal keeps everything `callback`
 * refers to in memory for as long as it lives itself.
 */
export const onCancel = (
  signal: AbortSignal | undefined,
  callback: () => void
): (() => void) => {
  const listener = () => callback()

  if (signal?.aborted) {
    Promise.resolve().then(callback)
  } else {
    signal?.addEventListener('abort', listener, { once: true })
  }

  return () => signal?.removeEventListener('abort', listener)
}
