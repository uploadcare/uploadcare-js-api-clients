import type { RouteContext, RouteHandler } from '../../core/router.js'
import {
  fileInfo,
  fileOf,
  isVisibleTo,
  sanitize,
  type Session,
  sessionOf,
  type FileRecord
} from '../../state/store.js'
import { isKnownPublicKey } from '../upload/auth.js'

export const REST_HOST = 'api.uploadcare.com'

/** The version the emulator speaks. */
const MEDIA_TYPE = 'application/vnd.uploadcare-v0.7+json'
/** Any version there ever was, or none in particular. */
const ACCEPTED =
  /application\/(vnd\.uploadcare-v0\.[1-7]\+json|json|\*)|\*\/\*/i
const OLD_VERSION = /uploadcare-v0\.[1-6]\+json/i

export const restJson = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
) =>
  Response.json(body, {
    status,
    headers: { 'content-type': MEDIA_TYPE, ...headers }
  })

export const restError = (status: number, detail: string) =>
  restJson({ detail }, status)

export const notFound = () => restError(404, 'Not found.')

/** For a path the API has no route for. */
export const pageNotFound = () =>
  new Response('<h1>Page not found</h1>\n', {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8' }
  })

export const restNotImplemented = (request: Request) =>
  restError(
    501,
    `@uploadcare/api-emulator does not implement ${request.method} ${request.url}`
  )

/**
 * The public key of an `Authorization` header, or why it is refused. The
 * sentences are the real API's. Whether the secret key or the signature is
 * right isn't checked: the emulator has no secret to check them against.
 */
const authenticate = (
  request: Request,
  session: Session
): { publicKey: string } | { refusal: string } => {
  const [name = '', ...words] = (
    request.headers.get('authorization') ?? ''
  ).split(' ')
  const scheme = name.toLowerCase()
  if (scheme !== 'uploadcare' && scheme !== 'uploadcare.simple')
    return { refusal: 'Authentication credentials were not provided.' }
  const credentials = words.join(' ').trim()
  if (!credentials.includes(':'))
    return { refusal: 'Incorrect authentication credentials.' }
  const [publicKey = '', ...secret] = credentials.split(':')
  if (!isKnownPublicKey(session, publicKey))
    return { refusal: `Public key ${publicKey} not found.` }
  if (secret.join(':') === '')
    return {
      refusal:
        scheme === 'uploadcare.simple'
          ? 'Secret key not found.'
          : 'Invalid signature. Please check your secret key.'
    }
  return { publicKey }
}

export type RestContext = RouteContext & {
  session: Session
  publicKey: string
}

/** Puts the REST API's gate in front of `handler`, checked in its order. */
export const rest =
  (
    handler: (context: RestContext) => Response | Promise<Response>
  ): RouteHandler =>
  (context) => {
    const { request } = context
    // Unlike the Upload API, this one insists on the trailing slash.
    if (!new URL(request.url).pathname.endsWith('/')) return pageNotFound()
    const accept = request.headers.get('accept') ?? '*/*'
    if (!ACCEPTED.test(accept))
      return restError(
        406,
        'Incorrect Accept header provided. Make sure to specify API version. Refer to REST API docs for details'
      )
    const session = sessionOf(request)
    const auth = authenticate(request, session)
    if ('refusal' in auth) return restError(401, auth.refusal)
    // The real API still answers some of these, in their own shapes.
    if (OLD_VERSION.test(accept) && !accept.toLowerCase().includes(MEDIA_TYPE))
      return restError(
        400,
        '@uploadcare/api-emulator has version 0.7 of the REST API only.'
      )
    return handler({ ...context, session, publicKey: auth.publicKey })
  }

/** A deleted file keeps its record, so it is still found here. */
export const recordOf = (session: Session, uuid: string, publicKey: string) => {
  const removed = session.removed.get(uuid)
  return removed && isVisibleTo(removed, publicKey)
    ? removed
    : fileOf(session, uuid, publicKey)
}

/** {@link rest} for the file in the path: a 404 when there is none. */
export const withFile = (
  handler: (
    file: FileRecord,
    context: RestContext
  ) => Response | Promise<Response>
) =>
  rest((context) => {
    const { params, session, publicKey } = context
    const file = recordOf(session, params.uuid ?? '', publicKey)
    return file ? handler(file, context) : notFound()
  })

/** `file` as every REST endpoint answers it. */
export const restFile = (request: Request, file: FileRecord) => {
  const { origin, searchParams } = new URL(request.url)
  return {
    datetime_removed: file.datetimeRemoved,
    datetime_stored: file.datetimeStored,
    datetime_uploaded: file.datetimeUploaded,
    is_image: Boolean(file.image),
    is_ready: true,
    mime_type: file.mimeType,
    original_file_url: file.datetimeRemoved
      ? null
      : `https://ucarecdn.com/${file.uuid}/${sanitize(file.name)}`,
    original_filename: file.name,
    size: file.size,
    url: `${origin}/files/${file.uuid}/`,
    uuid: file.uuid,
    variations: null,
    content_info: fileInfo(file).content_info,
    metadata: file.metadata,
    tags: file.tags,
    ...(searchParams
      .get('include')
      ?.split(/\s*,\s*/)
      .includes('appdata')
      ? { appdata: file.appdata ?? {} }
      : {})
  }
}

/** The request's own URL with some query parameters changed, for paging. */
export const linkTo = (
  request: Request,
  params: Record<string, string | number | undefined>
) => {
  const url = new URL(request.url)
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) url.searchParams.delete(name)
    else url.searchParams.set(name, String(value))
  }
  return url.toString()
}

/** Microseconds since the epoch; `NaN` for anything but a date. */
export const microsecondsOf = (date: string) => {
  const beyondMilliseconds = /\.\d{3}(\d{1,3})/.exec(date)?.[1] ?? ''
  return Date.parse(date) * 1000 + Number(beyondMilliseconds.padEnd(3, '0'))
}
