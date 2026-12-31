import { createHash, createHmac } from 'node:crypto'
import {
  handle,
  SESSION_HEADER,
  SIGNED_UPLOADS_SECRET_KEY
} from '../src/index.js'
import {
  assertMatchesRestSpec,
  assertMatchesSpec,
  UNSPECIFIED_OPERATIONS
} from './spec.js'

/**
 * The shortest bytes `imageSize` decodes as a real 1×1 JPEG: SOI, then an SOF0
 * frame header carrying the dimensions, then EOI. An image upload needs it to
 * come back with a non-null `image_info`, which the spec's `imageInfo` schema
 * requires (it isn't nullable, unlike its `video_info`/`content_info` siblings;
 * see README.md).
 */
export const JPEG_1X1 = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0xff, 0xd9
])

type Session = { session?: string }

type CallOptions = Session & {
  /**
   * Why this response is exempt from the spec check `call` runs: a scenario
   * answering in the emulator's place, or a status the vendored spec doesn't
   * document. A reason, not a flag, so every exemption says why at the call
   * site.
   */
  offSpec?: string
}

/**
 * The Upload API operation `request` is, for `assertMatchesSpec`; `undefined`
 * for one the published document gives nothing to validate against: the CDN and
 * telemetry hosts (not in the document), a part `PUT` (the document's
 * `/<presigned-url-x>` declares a `2XX` with no content), and
 * `UNSPECIFIED_OPERATIONS`. Any other Upload API path is validated, so a route
 * the document lacks fails loudly instead of passing unchecked.
 */
const specOperationOf = (request: Request) => {
  const url = new URL(request.url)
  if (url.host !== 'upload.uploadcare.com') return undefined
  const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
  if (request.method === 'PUT' && path.startsWith('/multipart/upload/'))
    return undefined
  if (UNSPECIFIED_OPERATIONS.has(`${request.method} ${path}`)) return undefined
  return { method: request.method, path }
}

/**
 * `handle()`, throwing instead of answering `undefined` when no route matches,
 * and checking every Upload API response against the published spec (see
 * `specOperationOf`). A dropped connection (`Response.error()`) has no response
 * to check.
 */
export const call = async (
  input: string | URL | Request,
  init?: RequestInit,
  { session, offSpec }: CallOptions = {}
) => {
  const request = new Request(input, init)
  if (session !== undefined) request.headers.set(SESSION_HEADER, session)
  const operation = specOperationOf(request)
  const response = await handle(request)
  if (!response)
    throw new Error(`no route answered ${request.method} ${request.url}`)
  if (operation && offSpec === undefined && response.type !== 'error')
    await assertMatchesSpec(response, operation)
  return response
}

/** The REST API's paths with parameters, as its document writes them. */
const REST_PATHS = [
  '/files/{uuid}/storage/',
  '/files/{uuid}/tags/',
  '/files/{uuid}/metadata/',
  '/files/{uuid}/metadata/{key}/',
  '/files/{uuid}/'
]
const RESERVED = ['/files/storage/', '/files/search/', '/files/local_copy/']

const restPathOf = (pathname: string) =>
  RESERVED.includes(pathname)
    ? pathname
    : (REST_PATHS.find((path) =>
        new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`).test(pathname)
      ) ?? pathname)

export const ACCEPT = 'application/vnd.uploadcare-v0.7+json'

/**
 * A REST API request with a valid key, checked against the REST spec. `body` is
 * sent as JSON.
 */
export const callRest = async (
  method: string,
  path: string,
  {
    body,
    headers,
    session,
    offSpec
  }: CallOptions & { body?: unknown; headers?: Record<string, string> } = {}
) => {
  const url = new URL(path, 'https://api.uploadcare.com')
  const response = await call(
    url,
    {
      method,
      headers: {
        accept: ACCEPT,
        authorization: 'Uploadcare.Simple demopublickey:secret',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? null : JSON.stringify(body)
    },
    { session }
  )
  if (offSpec === undefined)
    await assertMatchesRestSpec(response, {
      method,
      path: restPathOf(url.pathname)
    })
  return response
}

/** `callRest`, for a test that reads the answer: its status and JSON body. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- a cast, spelled once here instead of at every call
export const rest = async <Body = Record<string, unknown>>(
  ...args: Parameters<typeof callRest>
) => {
  const response = await callRest(...args)
  return {
    status: response.status,
    body: (response.status === 204 ? undefined : await response.json()) as Body
  }
}

/**
 * `offSpec` for a file that isn't an image: `fileUploadInfo.image_info` isn't
 * nullable in the spec (unlike `video_info`/`content_info`), but the real API
 * answers `null` for one, and so does the emulator. See README.md.
 */
export const NON_IMAGE_INFO = 'image_info: null, which the spec cannot express'

/**
 * `offSpec` for the `unknownProgress` preset: `fileUploadInfoProgressStatus`
 * types `total` as `number | null`, so it can't express the `'unknown'` string
 * upload-client's own test expects.
 */
export const UNKNOWN_TOTAL = "total: 'unknown', which the spec cannot express"

/** `POST /base/` with one file, answering the raw response. */
export const uploadFile = ({
  bytes = JPEG_1X1,
  name = 'a.jpg',
  type = 'image/jpeg',
  pubKey = 'demopublickey',
  fields = {},
  query = '',
  session
}: {
  bytes?: Uint8Array<ArrayBuffer>
  name?: string
  type?: string
  pubKey?: string
  fields?: Record<string, string>
  query?: string
} & Session = {}) => {
  const body = new FormData()
  body.set('UPLOADCARE_PUB_KEY', pubKey)
  for (const [key, value] of Object.entries(fields)) body.set(key, value)
  body.set('file', new File([bytes], name, { type }))
  return call(
    `https://upload.uploadcare.com/base/${query}`,
    { method: 'POST', body },
    { session }
  )
}

/** `uploadFile`, for a test that only needs the new file's uuid. */
export const upload = async (options?: Parameters<typeof uploadFile>[0]) =>
  ((await (await uploadFile(options)).json()) as { file: string }).file

/** `POST /group/` with `jsonerrors=1`. */
export const createGroup = (
  members: string[],
  {
    pubKey = 'demopublickey',
    session,
    offSpec
  }: { pubKey?: string } & CallOptions = {}
) => {
  const body = new FormData()
  body.set('pub_key', pubKey)
  members.forEach((member, index) => body.set(`files[${index}]`, member))
  return call(
    'https://upload.uploadcare.com/group/?jsonerrors=1',
    { method: 'POST', body },
    { session, offSpec }
  )
}

export const now = () => Math.floor(Date.now() / 1000)

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

/**
 * HS256 keyed with `sha256(secret)`, the way `generateAuthToken` signs. Written
 * out rather than imported from `@uploadcare/signed-uploads`, so the verifier
 * isn't tested against the code it checks, and so a test can sign claims
 * `generateAuthToken` refuses to mint.
 */
export const sign = (
  claims: object,
  secret = SIGNED_UPLOADS_SECRET_KEY,
  protectedHeader: object = { alg: 'HS256', typ: 'JWT' }
) => {
  const header = encode(protectedHeader)
  const payload = encode(claims)
  const key = createHash('sha256').update(secret, 'utf8').digest()
  const signature = createHmac('sha256', key)
    .update(`${header}.${payload}`)
    .digest('base64url')
  return `${header}.${payload}.${signature}`
}

/** A token the emulator accepts: `claims` plus an `exp` ten minutes out. */
export const token = (claims: object = {}) =>
  sign({ exp: now() + 600, ...claims })
