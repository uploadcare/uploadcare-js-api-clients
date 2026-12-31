import { isRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import type { FileRecord } from '../../state/store.js'
import { normalizeTags, tagProblem, tooManyTags } from '../../state/tags.js'
import {
  notFound,
  recordOf,
  rest,
  type RestContext,
  restError,
  restJson,
  withFile
} from './respond.js'
import { isStrings, itemProblems, listProblem, typeName } from './validate.js'

/**
 * The tags in one field of a body, or the answer that refuses them: before the
 * file is looked up, like the real API.
 */
const tagsIn = (field: string, value: unknown) => {
  if (!isStrings(value)) return restJson({ [field]: listProblem(value) }, 400)
  const problem = itemProblems(value, tagProblem)
  return problem === undefined
    ? normalizeTags(value)
    : restJson({ [field]: problem }, 400)
}

/** The fields of a body, or the answer that refuses what isn't an object. */
const fieldsOf = async (request: Request) => {
  const body: unknown = await request.json().catch(() => undefined)
  if (isRecord(body)) return body
  return body === undefined
    ? restError(400, 'JSON parse error.')
    : restJson(
        {
          non_field_errors: [
            `Invalid data. Expected a dictionary, but got ${typeName(body)}.`
          ]
        },
        400
      )
}

const fileIn = ({ session, params, publicKey }: RestContext) =>
  recordOf(session, params.uuid ?? '', publicKey)

const setTags = (file: FileRecord, next: string[]) => {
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
    rest(async (context) => {
      const body = await fieldsOf(context.request)
      if (body instanceof Response) return body
      const tags = tagsIn('tags', body.tags)
      if (tags instanceof Response) return tags
      const problem = tooManyTags(tags)
      if (problem !== undefined) return restJson({ tags: [problem] }, 400)
      const file = fileIn(context)
      return file ? setTags(file, tags) : notFound()
    })
  ),
  route(
    'PATCH',
    '/files/:uuid/tags/',
    rest(async (context) => {
      const body = await fieldsOf(context.request)
      if (body instanceof Response) return body
      const { add = [], delete: remove = [] } = body
      const added = tagsIn('add', add)
      if (added instanceof Response) return added
      const deleted = tagsIn('delete', remove)
      if (deleted instanceof Response) return deleted
      const file = fileIn(context)
      if (!file) return notFound()
      const kept = file.tags.filter((tag) => !deleted.includes(tag))
      const next = normalizeTags([...kept, ...added])
      const problem = tooManyTags(next)
      return problem === undefined
        ? setTags(file, next)
        : restError(400, problem)
    })
  )
]
