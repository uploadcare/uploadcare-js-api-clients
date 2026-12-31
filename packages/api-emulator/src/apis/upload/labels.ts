import { apiError } from '../../core/responses.js'
import { normalizeTags, tagProblem, tooManyTags } from '../../state/tags.js'

/**
 * The `metadata[<key>]` and `tags` (comma-separated) fields of an upload, or
 * the answer that refuses them. Metadata is kept as sent, without the API's
 * limits on it.
 */
export const labelsOf = (
  request: Request,
  fields: Iterable<[string, FormDataEntryValue]>
) => {
  const metadata: [string, string][] = []
  let tags: string[] = []
  for (const [name, value] of fields) {
    if (typeof value !== 'string') continue
    const key = /^metadata\[(.+)\]$/.exec(name)?.[1]
    if (key !== undefined) metadata.push([key, value])
    if (name === 'tags') tags = normalizeTags(value.split(','))
  }
  const problem = tooManyTags(tags) ?? tags.map(tagProblem).find(Boolean)
  return problem === undefined
    ? { metadata: Object.fromEntries(metadata), tags }
    : apiError(request, 400, problem, 'UploadViewsError')
}
