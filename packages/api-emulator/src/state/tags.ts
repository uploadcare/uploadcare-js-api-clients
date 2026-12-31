/** https://uploadcare.com/docs/file-tags/ */
const MAX_TAGS = 50

/** Lowercased and trimmed; empty ones and repeats dropped, first one wins. */
export const normalizeTags = (tags: readonly string[]) => [
  ...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))
]

/** Why a file can't have these (normalized) tags, if it can't. */
export const tagsProblem = (tags: readonly string[]) => {
  if (tags.length > MAX_TAGS)
    return `Too many tags: ${tags.length} (max ${MAX_TAGS}).`
  const long = tags.find((tag) => tag.length > 100)
  if (long !== undefined) return `Tag is too long: ${long} (max 100).`
  const invalid = tags.find((tag) => !/^[a-z0-9._-]+$/.test(tag))
  return invalid === undefined
    ? undefined
    : `Tag contains invalid characters: ${invalid}.`
}
