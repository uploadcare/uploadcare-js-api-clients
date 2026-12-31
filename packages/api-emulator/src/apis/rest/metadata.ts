import { route, type Route } from '../../core/router.js'
import { fileOf, type StoredFile } from '../../state/store.js'
import {
  notFound,
  rest,
  type RestContext,
  restError,
  restJson
} from './respond.js'

/** https://uploadcare.com/docs/file-metadata/ */
const KEY = /^[\w.:-]{1,64}$/

const withFile = (
  handler: (
    file: StoredFile,
    key: string,
    context: RestContext
  ) => Response | Promise<Response>
) =>
  rest((context) => {
    const { params, session, publicKey } = context
    const file = fileOf(session, params.uuid ?? '', publicKey)
    return file ? handler(file, params.key ?? '', context) : notFound()
  })

export const metadataRoutes: Route[] = [
  route(
    'GET',
    '/files/:uuid/metadata/',
    withFile((file) => restJson(file.metadata))
  ),
  route(
    'GET',
    '/files/:uuid/metadata/:key/',
    withFile((file, key) =>
      Object.hasOwn(file.metadata, key)
        ? restJson(file.metadata[key])
        : notFound()
    )
  ),
  route(
    'PUT',
    '/files/:uuid/metadata/:key/',
    withFile(async (file, key, { request }) => {
      const value: unknown = await request.json().catch(() => undefined)
      if (!KEY.test(key)) return notFound()
      if (typeof value !== 'string' || !value || value.length > 512)
        return restError(400, 'Invalid metadata value.')
      // A new object: `searchLag` keeps the old one.
      file.metadata = { ...file.metadata, [key]: value }
      return restJson(value)
    })
  ),
  route(
    'DELETE',
    '/files/:uuid/metadata/:key/',
    withFile((file, key) => {
      const { [key]: _, ...others } = file.metadata
      file.metadata = others
      return new Response(null, { status: 204 })
    })
  )
]
