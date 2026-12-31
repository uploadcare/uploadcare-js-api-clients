import { storedBy } from '../../core/body.js'
import { apiError } from '../../core/responses.js'
import { route, type Route } from '../../core/router.js'
import { protect } from './auth.js'
import { labelsOf } from './labels.js'
import { sessionOf, store } from '../../state/store.js'

/**
 * Direct upload. The file part is kept whole, because the CDN has to serve it
 * back.
 */
export const baseRoutes: Route[] = [
  route(
    'POST',
    '/base/',
    protect(async ({ request, publicKey }) => {
      const form = await request.formData()
      const part = form.get('file')
      if (!(part instanceof File)) {
        // schema: filesRequiredError
        return apiError(
          request,
          400,
          'Request does not contain files.',
          'FilesRequiredError'
        )
      }

      const labelled = labelsOf(request, form)
      if (labelled instanceof Response) return labelled

      const bytes = new Uint8Array(await part.arrayBuffer())
      const stored = store(sessionOf(request), {
        name: part.name,
        mimeType: part.type || 'application/octet-stream',
        bytes,
        publicKey,
        isStored: storedBy(form.get('UPLOADCARE_STORE')),
        ...labelled.labels
      })

      return Response.json({ file: stored.uuid }, { headers: labelled.headers })
    }, 'UPLOADCARE_PUB_KEY')
  )
]
