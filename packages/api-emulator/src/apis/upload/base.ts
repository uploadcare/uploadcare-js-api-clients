import { storedBy } from '../../core/body.js'
import { apiError } from '../../core/responses.js'
import { route, type Route } from '../../core/router.js'
import { protect, spendOperations } from './auth.js'
import { sessionOf, store } from '../../state/store.js'

/**
 * Direct upload of one or more files, each in a form field of its own. The
 * answer names each file's uuid by that field. The files are kept whole, because
 * the CDN has to serve them back.
 */
export const baseRoutes: Route[] = [
  route(
    'POST',
    '/base/',
    protect(async ({ request }) => {
      const form = await request.formData()
      const parts = [...form].filter(
        (entry): entry is [string, File] => entry[1] instanceof File
      )
      if (parts.length === 0) {
        // schema: filesRequiredError
        return apiError(
          request,
          400,
          'Request does not contain files.',
          'FilesRequiredError'
        )
      }

      const files = await Promise.all(
        parts.map(async ([field, part]) => ({
          field,
          name: part.name,
          mimeType: part.type || 'application/octet-stream',
          bytes: new Uint8Array(await part.arrayBuffer())
        }))
      )
      // Nothing is awaited from here on, so requests sent at once can't spend
      // the same operation.
      const exhausted = spendOperations(request, files.length)
      if (exhausted) return exhausted

      const session = sessionOf(request)
      const isStored = storedBy(form.get('UPLOADCARE_STORE'))
      return Response.json(
        Object.fromEntries(
          files.map(({ field, ...file }) => [
            field,
            store(session, { ...file, isStored }).uuid
          ])
        )
      )
    }, 'UPLOADCARE_PUB_KEY')
  )
]
