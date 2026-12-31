/** https://uploadcare.com/docs/file-metadata/ */
const MAX_KEYS = 50

/** Why a file can't have this much metadata, if it can't. */
export const tooManyKeys = (metadata: Record<string, string>) =>
  Object.keys(metadata).length > MAX_KEYS
    ? `Number of metadata keys is exceeded. The limit is ${MAX_KEYS}.`
    : undefined
