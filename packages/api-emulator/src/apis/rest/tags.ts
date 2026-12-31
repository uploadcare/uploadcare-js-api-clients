import { isRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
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
  const problem = itemProblems(value, (tag) =>
    tag.trim() ? tagProblem(tag) : 'This field may not be blank.'
  )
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
      if (!file) return notFound()
      const previous = file.tags
      file.tags = tags
      return restJson({
        tags,
        added: tags.filter((tag) => !previous.includes(tag)).toSorted(),
        deleted: previous.filter((tag) => !tags.includes(tag)).toSorted()
      })
    })
  ),
  route(
    'PATCH',
    '/files/:uuid/tags/',
    rest(async (context) => {
      const body = await fieldsOf(context.request)
      if (body instanceof Response) return body
      const toAdd = tagsIn('add', body.add === undefined ? [] : body.add)
      if (toAdd instanceof Response) return toAdd
      const toDelete = tagsIn(
        'delete',
        body.delete === undefined ? [] : body.delete
      )
      if (toDelete instanceof Response) return toDelete
      const file = fileIn(context)
      if (!file) return notFound()
      const previous = file.tags
      const kept = previous.filter((tag) => !toDelete.includes(tag))
      const added = toAdd.filter((tag) => !kept.includes(tag))
      const tags = [...kept, ...added]
      const problem = tooManyTags(tags)
      if (problem !== undefined) return restError(400, problem)
      file.tags = tags
      return restJson({
        tags,
        added,
        deleted: previous.filter((tag) => toDelete.includes(tag))
      })
    })
  )
]
