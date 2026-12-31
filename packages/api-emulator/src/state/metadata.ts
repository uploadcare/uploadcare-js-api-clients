/** https://uploadcare.com/docs/file-metadata/ */
export const MAX_KEYS = 50
const KEY = /^[\p{L}\p{N}_.:-]+$/u

const reasonToSkip = (key: string, value: unknown) => {
  if (!KEY.test(key)) return 'its invalid format'
  if (key.length > 64) return 'length limit'
  if (typeof value !== 'string') return 'invalid value type'
  if (!value) return 'empty value'
  if (value.includes('\0')) return 'invalid value format'
  if (value.length > 512) return 'length limit of value'
  return undefined
}

/**
 * The metadata a file gets from an upload or a copy. What can't be kept is
 * skipped, not refused: `warnings` says what and why.
 */
export const keepMetadata = (given: Iterable<[string, unknown]>) => {
  const kept: [string, string][] = []
  const warnings: string[] = []
  for (const [key, value] of given) {
    const reason =
      reasonToSkip(key, value) ??
      (kept.length >= MAX_KEYS ? 'limit of keys number' : undefined)
    if (reason === undefined) kept.push([key, String(value)])
    else
      warnings.push(
        `File's metadata key \`${key}\` has been skipped due to ${reason}`
      )
  }
  return { metadata: Object.fromEntries(kept), warnings }
}

/** The header `warnings` are answered in, if there are any. */
export const warningHeader = (
  warnings: readonly string[]
): Record<string, string> =>
  warnings.length > 0
    ? {
        // A header takes no other characters.
        warning: `199 Miscellaneous warning: ${warnings.join('; ').replace(/[^\x20-\x7e]/g, '?')}`
      }
    : {}
