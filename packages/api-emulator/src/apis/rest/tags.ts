import { jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import { fileOf, type StoredFile } from '../../state/store.js'
import { normalizeTags, tagsProblem } from '../../state/tags.js'
import { notFound, rest, type RestContext, restJson } from './respond.js'

export const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const withFile = (
  handler: (
    file: StoredFile,
    context: RestContext
  ) => Response | Promise<Response>
) =>
  rest((context) => {
    const { params, session, publicKey } = context
    const file = fileOf(session, params.uuid ?? '', publicKey)
    return file ? handler(file, context) : notFound()
  })

/** Gives `file` the tags `next`, unless it can't have them. */
const setTags = (file: StoredFile, next: string[], field: string) => {
  const problem = tagsProblem(next)
  if (problem !== undefined) return restJson({ [field]: [problem] }, 400)
  const previous = file.tags
  const added = next.filter((tag) => !previous.includes(tag)).toSorted()
  const deleted = previous.filter((tag) => !next.includes(tag)).toSorted()
  // The same set in another order is no write.
  if (added.length > 0 || deleted.length > 0) file.tags = next
  return restJson({ tags: file.tags, added, deleted })
}

const notAList = (field: string) =>
  restJson({ [field]: ['Expected a list of strings.'] }, 400)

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
      const tags = (await jsonRecord(request))?.tags
      return isStrings(tags)
        ? setTags(file, normalizeTags(tags), 'tags')
        : notAList('tags')
    })
  ),
  route(
    'PATCH',
    '/files/:uuid/tags/',
    withFile(async (file, { request }) => {
      const { add = [], delete: remove = [] } =
        (await jsonRecord(request)) ?? {}
      if (!isStrings(add)) return notAList('add')
      if (!isStrings(remove)) return notAList('delete')
      const gone = normalizeTags(remove)
      const kept = file.tags.filter((tag) => !gone.includes(tag))
      return setTags(file, normalizeTags([...kept, ...add]), 'add')
    })
  )
]
