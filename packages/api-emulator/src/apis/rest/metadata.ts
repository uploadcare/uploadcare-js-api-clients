import { route, type Route } from '../../core/router.js'
import { MAX_KEYS } from '../../state/metadata.js'
import {
  notFound,
  pageNotFound,
  restError,
  restJson,
  withFile
} from './respond.js'

/** https://uploadcare.com/docs/file-metadata/ */
const problemOf = (key: string, value: unknown) => {
  if (key.length > 64)
    return `Length of key \`${key}\` is exceeded. The limit is 64.`
  if (typeof value !== 'string')
    return `Invalid value type of key \`${key}\`. Expected string.`
  if (!value) return `Value of key \`${key}\` can not be empty.`
  if (value.length > 512)
    return `Value length of key \`${key}\` is exceeded. The limit is 512.`
  return undefined
}

export const metadataRoutes: Route[] = [
  route(
    'GET',
    '/files/:uuid/metadata/',
    withFile((file) => restJson(file.metadata))
  ),
  route(
    'GET',
    '/files/:uuid/metadata/:key/',
    withFile((file, { params: { key = '' } }) =>
      Object.hasOwn(file.metadata, key)
        ? restJson(file.metadata[key])
        : notFound()
    )
  ),
  route(
    'PUT',
    '/files/:uuid/metadata/:key/',
    withFile(async (file, { request, params: { key = '' } }) => {
      if (!/^[\w.:-]+$/.test(key)) return pageNotFound()
      const value: unknown = await request.json().catch(() => undefined)
      const isNew = !Object.hasOwn(file.metadata, key)
      const isFull = isNew && Object.keys(file.metadata).length >= MAX_KEYS
      const problem =
        problemOf(key, value) ??
        (isFull
          ? `Number of metadata keys per file has been exceeded. The limit is ${MAX_KEYS}.`
          : undefined)
      if (problem !== undefined) return restError(400, problem)
      // A new object: `searchLag` keeps the old one.
      file.metadata = { ...file.metadata, [key]: String(value) }
      return restJson(value, isNew ? 201 : 200)
    })
  ),
  route(
    'DELETE',
    '/files/:uuid/metadata/:key/',
    withFile((file, { params: { key = '' } }) => {
      const { [key]: _, ...others } = file.metadata
      file.metadata = others
      return new Response(null, { status: 204 })
    })
  )
]
