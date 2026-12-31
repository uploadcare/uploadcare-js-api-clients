import { bodyFields } from '../../core/body.js'
import { apiError } from '../../core/responses.js'
import type { RouteContext, RouteHandler } from '../../core/router.js'
import { type Session, sessionOf } from '../../state/store.js'

/**
 * The secret Bearer tokens are verified against: HS256 keyed with
 * `sha256(secret)`, as `@uploadcare/signed-uploads`' `generateAuthToken` mints
 * them. Exported from `.`, for a test that mints its own tokens;
 * `mintAuthToken` mints with it too.
 */
// Public test fixture, documented in the README — not a real credential.
export const SIGNED_UPLOADS_SECRET_KEY = 'mock_secret_key'

/**
 * A public key for a project with Signed Uploads on: pass it to the
 * `signedUploads` preset (`use('signedUploads', { publicKey })`) and mint its
 * tokens with `SIGNED_UPLOADS_SECRET_KEY`. Any key works there; this one saves
 * each suite inventing its own.
 */
// Public test fixture, documented in the README — not a real credential.
export const SIGNED_UPLOADS_PUBLIC_KEY = 'signed_uploads_public_key'

/**
 * The public keys of the demo account's projects. A preset that names a key
 * (`signedUploads`' `publicKey`, say) adds that project to its session.
 */
const ALLOWED_PUBLIC_KEYS = [
  'demopublickey',
  // Public test fixture, not a real credential.
  'secret_public_key'
]

/**
 * The Upload API checks the public key before it looks at anything else in the
 * request, so an unrelated 404 never masks a missing or invalid key.
 */
const requirePublicKey = (
  request: Request,
  session: Session,
  publicKey: string | null,
  paramName: string
) => {
  if (!publicKey)
    // schema: publicKeyRequiredError / uploadcarePublicKeyRequiredError
    return apiError(
      request,
      403,
      `${paramName} is required.`,
      'ProjectPublicKeyRequiredError'
    )
  if (
    !ALLOWED_PUBLIC_KEYS.includes(publicKey) &&
    !session.publicKeys.has(publicKey)
  )
    // schema: publicKeyInvalidError / uploadcarePublicKeyInvalidError
    return apiError(
      request,
      403,
      `${paramName} is invalid.`,
      'ProjectPublicKeyInvalidError'
    )
  return undefined
}

/** Matches the Upload API's own tolerance for clock drift. */
const CLOCK_LEEWAY_SECONDS = 30

/** `[status, content, errorCode]`, ready for `apiError`. */
type Rejection = [number, string, string]

const invalid = (reason: string): Rejection => [
  401,
  `Invalid token. Reason: ${reason}`,
  'AccessTokenInvalidError'
]

const utf8 = (text: string) => new TextEncoder().encode(text)

/** Throws on anything that isn't base64url. */
const base64urlBytes = (segment: string) => {
  if (!/^[\w-]*$/.test(segment)) throw new Error('not base64url')
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const decodeSegment = (segment: string): unknown =>
  JSON.parse(new TextDecoder().decode(base64urlBytes(segment)))

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const signingKey = async (usage: 'sign' | 'verify') => {
  const { subtle } = globalThis.crypto
  return subtle.importKey(
    'raw',
    await subtle.digest('SHA-256', utf8(SIGNED_UPLOADS_SECRET_KEY)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  )
}

export type MintAuthTokenOptions = {
  /** Milliseconds; a minute by default. */
  lifetime?: number
  /** The `jti` claim. */
  tokenId?: string
  /** `uc.restrictions.scope`: paths, exactly or as a `/*` prefix. */
  scope?: string[]
  /** `uc.restrictions.limits.operations`. */
  operations?: number
}

/**
 * A Bearer token the emulator accepts, signed with `SIGNED_UPLOADS_SECRET_KEY`
 * the way `generateAuthToken` signs, but with WebCrypto, so it mints in a page
 * too. Doesn't validate its options the way `generateAuthToken` does: a test
 * may want a token the API refuses.
 */
export const mintAuthToken = async ({
  lifetime = 60_000,
  tokenId,
  scope,
  operations
}: MintAuthTokenOptions = {}) => {
  const iat = Math.floor(Date.now() / 1000)
  const claims: Record<string, unknown> = {
    exp: iat + Math.floor(lifetime / 1000),
    iat
  }
  if (tokenId !== undefined) claims.jti = tokenId
  const restrictions: Record<string, unknown> = {}
  if (scope !== undefined) restrictions.scope = scope
  if (operations !== undefined) restrictions.limits = { operations }
  if (Object.keys(restrictions).length > 0) claims.uc = { restrictions }

  const header = { alg: 'HS256', typ: 'JWT' }
  const signed = [header, claims]
    .map((part) => base64url(utf8(JSON.stringify(part))))
    .join('.')
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    await signingKey('sign'),
    utf8(signed)
  )
  return `${signed}.${base64url(new Uint8Array(signature))}`
}

const MAX_OPERATIONS = 100_000

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/** Why no token may have this scope, if so. */
const scopeProblem = (items: string[]) => {
  if (items.length === 0) return 'can not be empty'
  if (items.length > 16) return 'can not contain more than 16 items'
  if (items.includes('')) return 'can not contain empty items'
  if (items.some((item) => item.length > 64))
    return 'can not contain items longer than 64 symbols'
  if (items.some((item) => !item.startsWith('/')))
    return 'items must start with `/`'
  if (items.some((item) => item.replace(/\/\*$/, '').includes('*')))
    return 'supports `*` only as the last symbol of an item, after a `/`'
  return undefined
}

type Claims = {
  exp?: unknown
  uc?: { restrictions?: { scope?: unknown; limits?: { operations?: unknown } } }
}

/**
 * The Upload API's Bearer-token rules, as far as an emulator can go: signature,
 * expiry and scope ({@link spendOperations} has the limit). Checked for real —
 * HS256 keyed with `sha256(SIGNED_UPLOADS_SECRET_KEY)`, as `generateAuthToken` mints them —
 * rather than recognising canned token strings, so `upload-client`'s
 * `authToken.test.ts` says the same thing against the emulator and against
 * production. The header's `alg` must be `HS256`. WebCrypto, not `node:crypto`,
 * so this entry stays browser-safe; `subtle.verify` is constant-time.
 *
 * `path` is the request path with a trailing slash (`/base/`), which is what
 * `uc.restrictions.scope` items match: exactly, or as a prefix when they end in
 * `/*`. An item that can't be one (a bare `*`, say) makes the whole token invalid
 * rather than simply matching nothing, as the API does.
 */
const verifyAuthToken = async (
  token: string,
  path: string
): Promise<Rejection | undefined> => {
  const [header, payload, signature, extra] = token.split('.')
  if (!header || !payload || !signature || extra !== undefined)
    return invalid('unreadable or not a JWT')

  let protectedHeader: { alg?: unknown }
  let claims: Claims
  let signatureBytes: Uint8Array<ArrayBuffer>
  try {
    protectedHeader = (decodeSegment(header) ?? {}) as { alg?: unknown }
    claims = (decodeSegment(payload) ?? {}) as Claims
    signatureBytes = base64urlBytes(signature)
  } catch {
    return invalid('unreadable or not a JWT')
  }

  if (protectedHeader.alg !== 'HS256') return invalid('alg must be `HS256`')

  const signed = utf8(`${header}.${payload}`)
  const key = await signingKey('verify')
  if (
    !(await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes,
      signed
    ))
  )
    return invalid('signature does not match')

  if (typeof claims.exp !== 'number') return invalid('exp is required')
  if (claims.exp + CLOCK_LEEWAY_SECONDS < Date.now() / 1000)
    return [401, 'Expired token.', 'AccessTokenExpiredError']

  // `null` is as good as nothing for both.
  const scope = claims.uc?.restrictions?.scope ?? undefined
  if (scope !== undefined && !isStrings(scope))
    return invalid('uc.restrictions.scope must be a list of strings')
  const operations = claims.uc?.restrictions?.limits?.operations ?? undefined
  if (
    operations !== undefined &&
    !(
      Number.isInteger(operations) &&
      1 <= Number(operations) &&
      Number(operations) <= MAX_OPERATIONS
    )
  )
    return invalid(
      `uc.restrictions.limits.operations must be an integer between 1 and ${MAX_OPERATIONS}`
    )
  if (scope !== undefined) {
    const problem = scopeProblem(scope)
    if (problem !== undefined)
      return invalid(`uc.restrictions.scope ${problem}`)
    const inScope = scope.some((item) =>
      item.endsWith('/*') ? path.startsWith(item.slice(0, -1)) : item === path
    )
    if (!inScope)
      return [
        403,
        `\`uc.restrictions.scope\` does not allow \`${path}\`.`,
        'ScopeForbiddenError'
      ]
  }

  return undefined
}

/** The token of `Authorization: Bearer <token>`. */
const bearerToken = (request: Request) =>
  /^bearer +(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]

/**
 * The endpoints that refuse a spent token before they look at the request. The
 * derivative POSTs check their body first, and `/group/` is free.
 */
const REFUSE_SPENT_FIRST = ['/base/', '/multipart/start/', '/from_url/']

/** The request's token and its limit, if it has one. */
const limitedToken = (request: Request) => {
  const token = bearerToken(request)
  if (!token) return undefined
  const claims = (decodeSegment(token.split('.')[1] ?? '') ?? {}) as Claims
  const limit = claims.uc?.restrictions?.limits?.operations
  return typeof limit === 'number' ? { token, limit } : undefined
}

/** The refusal, if the request's token has fewer than `count` operations left. */
const refuseSpent = (request: Request, count: number) => {
  const limited = limitedToken(request)
  if (!limited) return undefined
  const spent = sessionOf(request).tokenOperations.get(limited.token) ?? 0
  return spent + count > limited.limit
    ? apiError(
        request,
        403,
        'The operation limit of the token is exhausted.',
        'OperationsLimitExceededError'
      )
    : undefined
}

/**
 * Takes `count` operations off the limit of the request's Bearer token, or
 * answers the refusal when they are more than it has left. For a route behind
 * {@link protect} to call once nothing else can refuse the request: a refused one
 * costs nothing.
 *
 * The routes that call it are the ones with a price in the table at
 * https://uploadcare.com/docs/api/upload/authentication/#jwt-scope. The rest are
 * free: `/group/` by that table, `/info/`, `/group/info/`,
 * `/multipart/complete/` and `/derivative/status/` for not being in it.
 */
export const spendOperations = (request: Request, count = 1) => {
  const limited = limitedToken(request)
  if (!limited) return undefined
  const refusal = refuseSpent(request, count)
  if (refusal) return refusal
  const { tokenOperations } = sessionOf(request)
  const spent = tokenOperations.get(limited.token) ?? 0
  tokenOperations.set(limited.token, spent + count)
  return undefined
}

/**
 * A protected route's whole gate, in order:
 *
 * 1. A Bearer token, when an `Authorization` header is sent — checked instead of
 *    the public key, so an invalid key with a valid token succeeds (which is
 *    how a test proves the header reached the server). Sending `signature` or
 *    `expire` alongside it is refused: the client drops them when it sends a
 *    token, so either one arriving means something leaked.
 * 2. The public-key check.
 * 3. No token for a project with Signed Uploads on (the `signedUploads` preset):
 *    `SignatureRequiredError`.
 *
 * Unprotected routes (`/from_url/status/`, CDN, telemetry) never get here, so
 * they ignore `Authorization` the way the Upload API does. The part `PUT` doesn't
 * get here either, but drops the connection when it has one (see
 * `multipart.ts`).
 */
const authorize = async (
  request: Request,
  field: (name: string) => string | null,
  paramName: string
) => {
  const authorization = request.headers.get('authorization')
  if (authorization) {
    // A constant message: naming the offending parameter would echo a
    // request-derived value back.
    if (field('signature') || field('expire'))
      return apiError(
        request,
        403,
        'Do not use `signature` or `expire` together with a Bearer token.',
        'AccessTokenInvalidError'
      )
    const token = bearerToken(request)
    if (!token)
      return apiError(
        request,
        ...invalid('Authorization must be `Bearer <token>`')
      )
    const { pathname } = new URL(request.url)
    const path = pathname.endsWith('/') ? pathname : `${pathname}/`
    const rejection = await verifyAuthToken(token, path)
    if (rejection) return apiError(request, ...rejection)
    return REFUSE_SPENT_FIRST.includes(path)
      ? refuseSpent(request, 1)
      : undefined
  }

  const session = sessionOf(request)
  const publicKey = field(paramName)
  const refusal = requirePublicKey(request, session, publicKey, paramName)
  if (refusal) return refusal

  const { signedUploads } = session
  if (signedUploads === true || signedUploads.has(publicKey ?? ''))
    return apiError(
      request,
      400,
      '`signature` is required.',
      'SignatureRequiredError'
    )
  return undefined
}

/**
 * Puts the Upload API's gate in front of `handler`, which then gets the
 * request's public key too (`null` when a Bearer token stood in for it).
 *
 * `paramName` is both where the key is read from and the name a missing or
 * invalid one is reported under: `UPLOADCARE_PUB_KEY` for `/base/` and the
 * multipart routes, `pub_key` everywhere else. Every field — the key included —
 * is read from the body first (a form, or the derivative endpoints' JSON; see
 * `bodyFields`), then the query string.
 */
export const protect =
  (
    handler: (
      context: RouteContext & { publicKey: string | null }
    ) => ReturnType<RouteHandler>,
    paramName = 'pub_key'
  ): RouteHandler =>
  async (context) => {
    const body = await bodyFields(context.request)
    const query = new URL(context.request.url).searchParams
    const field = (name: string) => body.get(name) ?? query.get(name)
    const rejection = await authorize(context.request, field, paramName)
    return rejection ?? handler({ ...context, publicKey: field(paramName) })
  }
