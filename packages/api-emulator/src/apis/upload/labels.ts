import { apiError } from '../../core/responses.js'
import { tooManyKeys } from '../../state/metadata.js'
import { normalizeTags, tagProblem, tooManyTags } from '../../state/tags.js'

/**
 * The `metadata[<key>]` and `tags` (comma-separated) fields of an upload, or
 * the answer that refuses them. The keys and values of metadata are kept as
 * sent, without the API's limits on their length.
 */
export const labelsOf = (
  request: Request,
  fields: Iterable<[string, FormDataEntryValue]>
) => {
  const pairs: [string, string][] = []
  let tags: string[] = []
  for (const [name, value] of fields) {
    if (typeof value !== 'string') continue
    const key = /^metadata\[(.+)\]$/.exec(name)?.[1]
    if (key !== undefined) pairs.push([key, value])
    if (name === 'tags') tags = normalizeTags(value.split(','))
  }
  const metadata = Object.fromEntries(pairs)
  const problem =
    tooManyKeys(metadata) ??
    tooManyTags(tags) ??
    tags.map(tagProblem).find(Boolean)
  return problem === undefined
    ? { metadata, tags }
    : apiError(request, 400, problem, 'UploadViewsError')
}
