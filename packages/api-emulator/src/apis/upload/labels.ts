import { apiError } from '../../core/responses.js'
import { keepMetadata, warningHeader } from '../../state/metadata.js'
import { normalizeTags, tagProblem, tooManyTags } from '../../state/tags.js'

/**
 * The `metadata[<key>]` and `tags` (comma-separated) fields of an upload, with
 * the headers of its answer, or the answer that refuses the tags.
 */
export const labelsOf = (
  request: Request,
  fields: Iterable<[string, FormDataEntryValue]>
) => {
  const given = new Map<string, string>()
  const repeated = new Set<string>()
  let tags: string[] = []
  for (const [name, value] of fields) {
    if (typeof value !== 'string') continue
    const key = /^metadata\[(.+)\]$/.exec(name)?.[1]
    if (key !== undefined) {
      if (given.has(key)) repeated.add(key)
      given.set(key, value)
    }
    if (name === 'tags' && value) tags = value.split(',')
  }
  const normalized = normalizeTags(tags)
  const problem = tags.some((tag) => !tag.trim())
    ? 'Tag may not be blank.'
    : (tooManyTags(normalized) ?? normalized.map(tagProblem).find(Boolean))
  if (problem !== undefined)
    return apiError(request, 400, problem, 'UploadViewsError')

  const { metadata, warnings } = keepMetadata(given)
  const duplicates = Array.from(
    repeated,
    (key) =>
      `Some values of file's metadata key \`${key}\` have been skipped due to key duplicates`
  )
  return {
    labels: { metadata, tags: normalized },
    headers: warningHeader([...duplicates, ...warnings])
  }
}
