/** https://uploadcare.com/docs/file-tags/ */
const MAX_TAGS = 50

/** Lowercased and trimmed; empty ones and repeats dropped, first one wins. */
export const normalizeTags = (tags: readonly string[]) => [
  ...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))
]

/** Why a file can't have this many (normalized) tags, if it can't. */
export const tooManyTags = (tags: readonly string[]) =>
  tags.length > MAX_TAGS
    ? `Too many tags: ${tags.length} (max ${MAX_TAGS}).`
    : undefined

/** Why `tag` is no tag, if it isn't. */
export const tagProblem = (tag: string) => {
  const trimmed = tag.trim()
  if (trimmed.length > 100)
    return `Tag too long: ${trimmed.length} chars (max 100).`
  return /^[\w.-]*$/.test(trimmed)
    ? undefined
    : 'Tag contains invalid characters. Allowed: Latin letters, digits, hyphen, underscore, dot.'
}
