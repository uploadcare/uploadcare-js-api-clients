import { jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import type { StoredFile } from '../../state/store.js'
import { normalizeTags, tagProblem, tooManyTags } from '../../state/tags.js'
import { restError, restJson, withFile } from './respond.js'
import { isStrings, itemProblems, listProblem } from './validate.js'

/** The tags in one field of a body, or the answer that refuses them. */
const tagsIn = (field: string, value: unknown) => {
  if (!isStrings(value)) return restJson({ [field]: listProblem(value) }, 400)
  const problem = itemProblems(value, tagProblem)
  return problem === undefined
    ? normalizeTags(value)
    : restJson({ [field]: problem }, 400)
}

/** Gives `file` the tags `next`, unless there are too many. */
const setTags = (file: StoredFile, next: string[]) => {
  const problem = tooManyTags(next)
  if (problem !== undefined) return restError(400, problem)
  const previous = file.tags
  const added = next.filter((tag) => !previous.includes(tag)).toSorted()
  const deleted = previous.filter((tag) => !next.includes(tag)).toSorted()
  // The same set in another order is no write.
  if (added.length > 0 || deleted.length > 0) file.tags = next
  return restJson({ tags: file.tags, added, deleted })
}

export const tagsRoutes: Route[] = [
  route(
    'GET',
    '/files/:uuid/tags/',
    withFile((file) => restJson({ tags: file.tags }))
  ),
  route(
    'PUT',
    '/files/:uuid/tags/',
    withFile(async (file, { request }) => {
      const tags = tagsIn('tags', (await jsonRecord(request))?.tags)
      return tags instanceof Response ? tags : setTags(file, tags)
    })
  ),
  route(
    'PATCH',
    '/files/:uuid/tags/',
    withFile(async (file, { request }) => {
      const body = (await jsonRecord(request)) ?? {}
      const added = tagsIn('add', body.add ?? [])
      if (added instanceof Response) return added
      const deleted = tagsIn('delete', body.delete ?? [])
      if (deleted instanceof Response) return deleted
      const kept = file.tags.filter((tag) => !deleted.includes(tag))
      return setTags(file, normalizeTags([...kept, ...added]))
    })
  )
]
