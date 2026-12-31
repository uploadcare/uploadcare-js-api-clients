import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEMO_IMAGE_UUID,
  mintAuthToken,
  resetSession,
  SIGNED_UPLOADS_SECRET_KEY
} from '../src/index.js'
import { call, now, sign, token } from './emulator.js'
import { jsonError } from './spec.js'
import { sessionOf } from '../src/state/store.js'

/**
 * Bearer-token auth — the gate `auth.ts`'s `protect` puts in front of every
 * protected route.
 *
 * Token rejections are asserted directly rather than through
 * `assertMatchesSpec`: the vendored 2024-02-12 spec documents no 401 and none
 * of the token error codes.
 */

beforeEach(() => resetSession())

const base = (
  options: {
    authorization?: string
    publicKey?: string
    fields?: Record<string, string>
    query?: string
  } = {}
) => {
  const body = new FormData()
  body.set('UPLOADCARE_PUB_KEY', options.publicKey ?? 'invalid_key')
  for (const [name, value] of Object.entries(options.fields ?? {}))
    body.set(name, value)
  body.set('file', new File([new Uint8Array([1])], 'a.bin'))
  return call(
    `https://upload.uploadcare.com/base/?jsonerrors=1${options.query ?? ''}`,
    {
      method: 'POST',
      body,
      headers: options.authorization
        ? { authorization: options.authorization }
        : {}
    },
    { offSpec: 'the spec documents no 401 and no token error (see above)' }
  )
}

const bearer = (value: string) => base({ authorization: `Bearer ${value}` })

const expectUploaded = async (response: Response) => {
  const body = (await response.clone().json()) as { file?: string }
  expect(body.file).toEqual(expect.any(String))
}

const expectRejected = async (
  response: Response,
  status: number,
  code: string,
  content: string | RegExp
) => {
  const error = await jsonError(response)
  expect(error.status_code).toBe(status)
  expect(error.error_code).toBe(code)
  expect(error.content).toMatch(content)
}

it('accepts a valid token on /base/, even with an invalid public key', async () => {
  await expectUploaded(await bearer(token()))
})

it('rejects something that is not a JWT', async () => {
  await expectRejected(
    await bearer('not-a-jwt'),
    401,
    'AccessTokenInvalidError',
    'Invalid token. Reason: unreadable or not a JWT'
  )
})

it('rejects a token signed with the wrong secret', async () => {
  await expectRejected(
    await bearer(sign({ exp: now() + 600 }, 'not-the-secret')),
    401,
    'AccessTokenInvalidError',
    'Invalid token. Reason: signature does not match'
  )
})

it('rejects a correctly signed token whose `alg` is not HS256', async () => {
  await expectRejected(
    await bearer(
      sign({ exp: now() + 600 }, SIGNED_UPLOADS_SECRET_KEY, { alg: 'none' })
    ),
    401,
    'AccessTokenInvalidError',
    'Invalid token. Reason: alg must be `HS256`'
  )
})

it('rejects a token without `exp`', async () => {
  await expectRejected(
    await bearer(sign({})),
    401,
    'AccessTokenInvalidError',
    /^Invalid token\. Reason: exp is required$/
  )
})

it('rejects an expired token', async () => {
  await expectRejected(
    await bearer(token({ exp: now() - 3600 })),
    401,
    'AccessTokenExpiredError',
    'Expired token.'
  )
})

describe('on a frozen clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('accepts a token expired 29s ago, inside the 30s clock leeway', async () => {
    await expectUploaded(await bearer(token({ exp: now() - 29 })))
  })

  it('rejects a token expired 31s ago, past the 30s clock leeway', async () => {
    await expectRejected(
      await bearer(token({ exp: now() - 31 })),
      401,
      'AccessTokenExpiredError',
      'Expired token.'
    )
  })

  it('mints tokens issued now', async () => {
    expect(claimsOf(await mintAuthToken()).iat).toBe(now())
  })
})

it('rejects a malformed scope item', async () => {
  await expectRejected(
    await bearer(token({ uc: { restrictions: { scope: ['*'] } } })),
    401,
    'AccessTokenInvalidError',
    /must start with `\/`/
  )
})

it.each<[string, string[], string]>([
  ['an empty scope', [], 'can not be empty'],
  [
    'a scope of 17 items',
    Array.from({ length: 17 }, () => '/base/'),
    'can not contain more than 16 items'
  ],
  ['an empty item', ['/base/', ''], 'can not contain empty items'],
  [
    'an item of 65 characters',
    [`/${'x'.repeat(64)}`],
    'can not contain items longer than 64 symbols'
  ],
  ...['/ba*', '/*/base/', '/base/**'].map(
    (item): [string, string[], string] => [
      item,
      [item],
      'supports `*` only as the last symbol of an item, after a `/`'
    ]
  )
])('rejects %s', async (_, scope, reason) => {
  await expectRejected(
    await bearer(token({ uc: { restrictions: { scope } } })),
    401,
    'AccessTokenInvalidError',
    `Invalid token. Reason: uc.restrictions.scope ${reason}`
  )
})

it.each([['/multipart/*'], [[['/base/']]], [['/base/', 5]], [{ 0: '/base/' }]])(
  'rejects the scope %j, which is not a list of texts',
  async (scope) => {
    await expectRejected(
      await bearer(token({ uc: { restrictions: { scope } } })),
      401,
      'AccessTokenInvalidError',
      'Invalid token. Reason: uc.restrictions.scope must be a list of strings'
    )
  }
)

it.each(['1', 1.5, 0, -1, 100_001, true, [1]])(
  'rejects a limit of %j operations',
  async (operations) => {
    await expectRejected(
      await bearer(token({ uc: { restrictions: { limits: { operations } } } })),
      401,
      'AccessTokenInvalidError',
      'Invalid token. Reason: uc.restrictions.limits.operations must be an integer between 1 and 100000'
    )
  }
)

it.each([
  [{ scope: null, limits: { operations: null } }],
  [{ limits: { operations: 100_000 } }]
])('accepts the restrictions %j', async (restrictions) => {
  await expectUploaded(await bearer(token({ uc: { restrictions } })))
})

it('refuses an endpoint outside the scope', async () => {
  await expectRejected(
    await bearer(token({ uc: { restrictions: { scope: ['/multipart/*'] } } })),
    403,
    'ScopeForbiddenError',
    '`uc.restrictions.scope` does not allow `/base/`.'
  )
})

it('accepts every endpoint with a `/*` scope', async () => {
  await expectUploaded(
    await bearer(token({ uc: { restrictions: { scope: ['/*'] } } }))
  )
})

it('spends `limits.operations`, then refuses', async () => {
  const limited = token({ uc: { restrictions: { limits: { operations: 1 } } } })
  await expectUploaded(await bearer(limited))
  await expectRejected(
    await bearer(limited),
    403,
    'OperationsLimitExceededError',
    'The operation limit of the token is exhausted.'
  )
})

const limitedTo = (operations: number) =>
  token({ uc: { restrictions: { limits: { operations } } } })
const expectSpent = async (limited: string) =>
  expectRejected(
    await bearer(limited),
    403,
    'OperationsLimitExceededError',
    'The operation limit of the token is exhausted.'
  )
const send = (
  limited: string,
  method: string,
  path: string,
  body: BodyInit | null = null
) =>
  call(
    `https://upload.uploadcare.com${path}`,
    { method, body, headers: { authorization: `Bearer ${limited}` } },
    { offSpec: 'only what the request costs is asserted here' }
  )
const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) data.set(name, value)
  return data
}
const start = (size = '10000000') =>
  form({ filename: 'a.bin', size, content_type: 'application/octet-stream' })
const FROM_URL = '/from_url/?source_url=https://ucarecdn.com/a.jpg'
const picture = { prompt: 'a cat', filename: 'a.png', aspect_ratio: [1, 1] }

describe('what `limits.operations` counts', () => {
  it.each<[string, string, BodyInit | null]>([
    ['POST', '/multipart/start/', start()],
    ['POST', FROM_URL, null],
    ['POST', '/derivative/image/generate/', JSON.stringify(picture)],
    [
      'POST',
      '/derivative/image/edit/',
      JSON.stringify({ ...picture, source: DEMO_IMAGE_UUID })
    ]
  ])('one for %s %s', async (method, path, body) => {
    const limited = limitedTo(1)
    expect((await send(limited, method, path, body)).status).toBe(200)
    await expectSpent(limited)
  })

  it('one for every file of a direct upload, or none if they are too many', async () => {
    const session = resetSession()
    const before = session.files.size
    const files = form({})
    files.set('file', new Blob(['1']), 'a')
    files.set('file2', new Blob(['22']), 'b')

    const short = limitedTo(1)
    expect((await send(short, 'POST', '/base/', files)).status).toBe(403)
    expect(session.files.size).toBe(before)
    await expectUploaded(await bearer(short))

    const enough = limitedTo(2)
    expect((await send(enough, 'POST', '/base/', files)).status).toBe(200)
    expect(session.files.size).toBe(before + 3)
    await expectSpent(enough)
  })

  it('nothing for a token without a limit', async () => {
    resetSession()
    await expectUploaded(await bearer(token({})))
    expect(sessionOf(new Request('https://x.test')).tokenOperations.size).toBe(
      0
    )
  })

  it('none for a direct upload over 100 MB in all', async () => {
    const session = resetSession()
    const before = session.files.size
    const limited = limitedTo(2)
    const half = new Blob([new Uint8Array(50 * 1024 ** 2)])
    const large = form({})
    large.set('file', half, 'a')
    large.set('file2', new Blob([half, 'x']), 'b')
    const refused = await send(limited, 'POST', '/base/', large)
    expect(refused.status).toBe(413)
    expect(await refused.text()).toBe('The size of the request is too large.')
    expect(session.files.size).toBe(before)

    // Both operations are left, and 100 MB is no more than the limit.
    large.set('file2', half, 'b')
    expect((await send(limited, 'POST', '/base/', large)).status).toBe(200)
    await expectSpent(limited)
  })

  it('one for several files of one field, of which the last is kept', async () => {
    const session = resetSession()
    const before = session.files.size
    const limited = limitedTo(1)
    const repeated = form({})
    repeated.append('file', new Blob(['1']), 'a')
    repeated.append('file', new Blob(['22']), 'b')

    const answer = await send(limited, 'POST', '/base/', repeated)
    const { file } = (await answer.json()) as { file: string }
    expect(session.files.size).toBe(before + 1)
    expect(session.files.get(file)).toMatchObject({ name: 'b', size: 2 })
    await expectSpent(limited)
  })

  it('refuses a spent token before it looks at an upload, but not for a group', async () => {
    const limited = limitedTo(1)
    await expectUploaded(await bearer(limited))
    for (const [path, body] of [
      ['/base/', form({})],
      ['/multipart/start/', start('1')],
      ['/from_url/', null]
    ] as const)
      expect(await (await send(limited, 'POST', path, body)).text()).toBe(
        'The operation limit of the token is exhausted.'
      )
    // The derivative endpoints look at the request first.
    const generate = '/derivative/image/generate/'
    expect((await send(limited, 'POST', generate, '{}')).status).toBe(400)
    expect(
      (await send(limited, 'POST', generate, JSON.stringify(picture))).status
    ).toBe(403)
    const group = form({ 'files[0]': DEMO_IMAGE_UUID })
    expect((await send(limited, 'POST', '/group/', group)).status).toBe(200)
  })

  it('none for a file that could not be read', async () => {
    const limited = limitedTo(1)
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValueOnce(
      new Error('unreadable')
    )
    await expect(bearer(limited)).rejects.toThrow('unreadable')
    await expectUploaded(await bearer(limited))
  })

  it('no more than the limit, of requests sent at once', async () => {
    const session = resetSession()
    const before = session.files.size
    const limited = limitedTo(1)
    const answers = await Promise.all(
      Array.from({ length: 32 }, () => bearer(limited))
    )
    const bodies = await Promise.all(
      answers.map((answer) => answer.json() as Promise<{ file?: string }>)
    )
    expect(bodies.filter(({ file }) => file !== undefined)).toHaveLength(1)
    expect(session.files.size).toBe(before + 1)
  })

  it('none for a group, a read, or the end of a multipart upload', async () => {
    const limited = limitedTo(2)
    const started = await send(limited, 'POST', '/multipart/start/', start())
    const { uuid, parts } = (await started.json()) as {
      uuid: string
      parts: string[]
    }
    for (const part of parts) await call(part, { method: 'PUT', body: 'x' })

    const group = await send(
      limited,
      'POST',
      '/group/',
      form({ 'files[0]': DEMO_IMAGE_UUID })
    )
    const { id } = (await group.json()) as { id: string }
    const free = [
      await send(limited, 'POST', '/multipart/complete/', form({ uuid })),
      await send(limited, 'GET', `/info/?file_id=${uuid}`),
      await send(limited, 'GET', `/group/info/?group_id=${id}`)
    ]
    expect([group, ...free].map(({ status }) => status)).toEqual([
      200, 200, 200, 200
    ])

    await expectUploaded(await bearer(limited))
    await expectSpent(limited)
  })

  it('none for polling a derivative', async () => {
    const limited = limitedTo(2)
    const job = await send(
      limited,
      'POST',
      '/derivative/image/generate/',
      JSON.stringify(picture)
    )
    const { job_id } = (await job.json()) as { job_id: string }
    const poll = `/derivative/status/?job_id=${job_id}`
    for (let polls = 0; polls < 3; polls += 1)
      expect((await send(limited, 'GET', poll)).status).toBe(200)
    await expectUploaded(await bearer(limited))
  })

  it('one for a URL that was uploaded before', async () => {
    const limited = limitedTo(2)
    const dedupe = `${FROM_URL}&check_URL_duplicates=1&save_URL_duplicates=1`
    await send(limited, 'POST', dedupe)
    const again = await send(limited, 'POST', dedupe)
    expect(await again.json()).toMatchObject({ type: 'file_info' })
    await expectSpent(limited)
  })

  it('none for a request that is refused', async () => {
    const limited = limitedTo(1)
    const refused = [
      await send(limited, 'POST', '/base/', form({})),
      await send(limited, 'POST', '/multipart/start/', start('1')),
      await send(limited, 'POST', '/from_url/'),
      await send(limited, 'POST', '/derivative/image/edit/', '{}')
    ]
    expect(refused.map(({ status }) => status)).toEqual([400, 400, 400, 400])
    await expectUploaded(await bearer(limited))
  })
})

it('refuses a Bearer token sent with `signature`', async () => {
  await expectRejected(
    await base({
      authorization: `Bearer ${token()}`,
      fields: { signature: 'x' }
    }),
    403,
    'AccessTokenInvalidError'
  )
})

it('refuses a Bearer token sent with `expire` in the query', async () => {
  await expectRejected(
    await base({ authorization: `Bearer ${token()}`, query: '&expire=1' }),
    403,
    'AccessTokenInvalidError'
  )
})

it('refuses an Authorization header that is not Bearer', async () => {
  await expectRejected(
    await base({ authorization: 'Basic x' }),
    401,
    'AccessTokenInvalidError',
    'Invalid token. Reason: Authorization must be `Bearer <token>`'
  )
})

it('ignores Authorization on /from_url/status/', async () => {
  const response = await call(
    'https://upload.uploadcare.com/from_url/status/?jsonerrors=1&token=nope',
    { headers: { authorization: 'Bearer rubbish' } }
  )
  const body = (await response.clone().json()) as { status?: string }
  expect(body.status).toBe('unknown')
})

it('forgets spent operations on resetSession', async () => {
  const limited = token({ uc: { restrictions: { limits: { operations: 1 } } } })
  await expectUploaded(await bearer(limited))
  resetSession()
  await expectUploaded(await bearer(limited))
})

const claimsOf = (jwt: string) =>
  JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
    iat: number
    exp: number
    jti?: string
    uc?: unknown
  }

it('mints tokens it accepts, a minute long by default', async () => {
  const minted = await mintAuthToken()
  await expectUploaded(await bearer(minted))
  const { iat, exp, jti, uc } = claimsOf(minted)
  expect(exp - iat).toBe(60)
  expect(jti).toBeUndefined()
  expect(uc).toBeUndefined()
})

it('mints with a lifetime, a token id, a scope and an operation limit', async () => {
  const minted = await mintAuthToken({
    lifetime: 600_000,
    tokenId: 'abc',
    scope: ['/multipart/*'],
    operations: 1
  })
  expect(claimsOf(minted)).toMatchObject({
    jti: 'abc',
    uc: { restrictions: { scope: ['/multipart/*'], limits: { operations: 1 } } }
  })
  const { iat, exp } = claimsOf(minted)
  expect(exp - iat).toBe(600)
  await expectRejected(
    await bearer(minted),
    403,
    'ScopeForbiddenError',
    '`uc.restrictions.scope` does not allow `/base/`.'
  )
})

it('verifies against the exported secret', async () => {
  await expectUploaded(
    await bearer(sign({ exp: now() + 600 }, SIGNED_UPLOADS_SECRET_KEY))
  )
})
