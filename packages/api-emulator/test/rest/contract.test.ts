import { beforeEach, describe, expect, it } from 'vitest'
import { createFetch, DEMO_IMAGE_UUID, resetSession } from '../../src/index.js'

/**
 * What the emulator shares with the real REST API, asserted the same way
 * against both; see `../contract.test.ts`. With `REST_CONTRACT_BASE_URL` set
 * (`npm run test:contract` does), these go there instead of to the emulator,
 * with the keys of rest-client's test project. Every request either reads or is
 * refused, so a run changes nothing in the project. Only statuses, messages and
 * the shape of an answer are compared, so a failure prints nothing about the
 * project's files.
 */

const {
  REST_CONTRACT_BASE_URL: baseUrl,
  REST_CLIENT_DEFAULT_PUBLIC_KEY: publicKey,
  REST_CLIENT_DEFAULT_SECRET_KEY: secretKey
} = process.env
const isReal = baseUrl !== undefined
if (isReal && !(publicKey && secretKey))
  throw new Error(
    'REST_CONTRACT_BASE_URL is set, but REST_CLIENT_DEFAULT_PUBLIC_KEY and REST_CLIENT_DEFAULT_SECRET_KEY are not'
  )

const origin = new URL(baseUrl ?? 'https://api.uploadcare.com').origin
const answer = isReal ? fetch : createFetch()
/** Everything that went out, with the keys: the last test reads it. */
const sent: { method: string; origin: string; redirect: string }[] = []
const send = (request: Request) => {
  const { method, url, redirect } = request
  sent.push({ method, origin: new URL(url).origin, redirect })
  return answer(request)
}
const AUTHORIZATION = isReal
  ? `Uploadcare.Simple ${publicKey}:${secretKey}`
  : 'Uploadcare.Simple demopublickey:secret'
/** A stored file of the project: rest-client's `DEFAULT_UUID`. */
const FILE = isReal ? 'd8cb0d0b-7820-448a-804f-0770ca1894e7' : DEMO_IMAGE_UUID
/** One that rest-client's tests set metadata on: its `METADATA_UUID`. */
const LABELED = isReal
  ? '5e307cf1-87b8-4321-90ec-ce4ac42a06e1'
  : DEMO_IMAGE_UUID
const UNKNOWN = '00000000-0000-4000-8000-000000000000'

const request = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) => {
  // A path from a page link can be `//another.host/`: the keys don't go there.
  const url = new URL(path, origin)
  if (url.origin !== origin)
    throw new Error(`Not sending the keys to ${url.origin}`)
  const response = await send(
    new Request(url, {
      method,
      redirect: 'error',
      headers: {
        accept: 'application/vnd.uploadcare-v0.7+json',
        authorization: AUTHORIZATION,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers
      },
      body:
        body === undefined ? null : body === BROKEN ? '{' : JSON.stringify(body)
    })
  )
  const text = await response.text()
  const isJson = response.headers.get('content-type')?.includes('json')
  return { status: response.status, body: isJson ? JSON.parse(text) : text }
}

beforeEach(() => {
  resetSession()
})

/** Sent as a body that isn't JSON. */
const BROKEN = Symbol('{')
/** The real project has deleted files; the emulator needs one. */
const deleteFile = async () => {
  if (!isReal)
    await answer(new URL(`/files/${FILE}/storage/`, origin), {
      method: 'DELETE',
      headers: { authorization: AUTHORIZATION }
    })
}
const NOT_FOUND = { detail: 'Not found.' }
const PAGE_NOT_FOUND = '<h1>Page not found</h1>\n'
const TOO_MANY = Array.from({ length: 51 }, (_, index) => `t${index}`)
const NOT_A_LIST = 'Expected a list of items but got type "str".'
const BAD_TAG =
  'Tag contains invalid characters. Allowed: Latin letters, digits, hyphen, underscore, dot.'
const NO_CRITERION = {
  non_field_errors: ['At least one search criterion must be specified.']
}
const NO_OPERATOR = { non_field_errors: ['At least one operator is required.'] }
const NO_TAGS = {
  tags: {
    non_field_errors: [
      'At least one of "any", "all", "none" must be non-empty.'
    ]
  }
}

it.each<[string, string, unknown, number, unknown]>([
  ['GET', `/files/${UNKNOWN}/`, undefined, 404, NOT_FOUND],
  ['GET', '/files/not-a-uuid/', undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/storage/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${UNKNOWN}/metadata/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${UNKNOWN}/metadata/key/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${LABELED}/metadata/no-such-key/`, undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/metadata/key/`, 'value', 404, NOT_FOUND],
  [
    'PUT',
    `/files/${LABELED}/metadata/key/`,
    '',
    400,
    { detail: 'Value of key `key` can not be empty.' }
  ],
  [
    'PUT',
    `/files/${LABELED}/metadata/key/`,
    5,
    400,
    { detail: 'Invalid value type of key `key`. Expected string.' }
  ],
  [
    'PUT',
    `/files/${LABELED}/metadata/key/`,
    'x'.repeat(513),
    400,
    { detail: 'Value length of key `key` is exceeded. The limit is 512.' }
  ],
  ['PUT', `/files/${LABELED}/metadata/a%20b/`, 'value', 404, PAGE_NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/metadata/key/`, '', 404, NOT_FOUND],
  [
    'PUT',
    `/files/${LABELED}/metadata/${'k'.repeat(65)}/`,
    'value',
    400,
    {
      detail: `Length of key \`${'k'.repeat(65)}\` is exceeded. The limit is 64.`
    }
  ],
  ['GET', `/files/${UNKNOWN}/tags/`, undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/tags/`, { tags: [] }, 404, NOT_FOUND],
  [
    'PUT',
    `/files/${UNKNOWN}/tags/`,
    { tags: ['cat', ' '] },
    400,
    { tags: { 1: ['This field may not be blank.'] } }
  ],
  [
    'PUT',
    `/files/${UNKNOWN}/tags/`,
    {},
    400,
    { tags: ['This field is required.'] }
  ],
  [
    'PATCH',
    `/files/${UNKNOWN}/tags/`,
    { add: 'cat' },
    400,
    { add: [NOT_A_LIST] }
  ],
  ['PATCH', `/files/${UNKNOWN}/tags/`, { add: TOO_MANY }, 404, NOT_FOUND],
  [
    'PATCH',
    `/files/${UNKNOWN}/tags/`,
    { add: null },
    400,
    { add: ['This field may not be null.'] }
  ],
  [
    'PATCH',
    `/files/${UNKNOWN}/tags/`,
    { delete: ['two words'] },
    400,
    { delete: { 0: [BAD_TAG] } }
  ],
  [
    'PATCH',
    `/files/${UNKNOWN}/tags/`,
    [],
    400,
    { non_field_errors: ['Invalid data. Expected a dictionary, but got list.'] }
  ],
  [
    'PATCH',
    `/files/${UNKNOWN}/tags/`,
    BROKEN,
    400,
    { detail: expect.stringMatching(/^JSON parse error/) }
  ],
  [
    'PUT',
    `/files/${FILE}/tags/`,
    {},
    400,
    { tags: ['This field is required.'] }
  ],
  ['PUT', `/files/${FILE}/tags/`, { tags: 'cat' }, 400, { tags: [NOT_A_LIST] }],
  [
    'PUT',
    `/files/${FILE}/tags/`,
    { tags: [5, null] },
    400,
    { tags: { 0: ['Not a valid string.'], 1: ['This field may not be null.'] } }
  ],
  [
    'PUT',
    `/files/${FILE}/tags/`,
    { tags: ['two words'] },
    400,
    { tags: { 0: [BAD_TAG] } }
  ],
  [
    'PATCH',
    `/files/${FILE}/tags/`,
    { add: ['two words'] },
    400,
    { add: { 0: [BAD_TAG] } }
  ],
  [
    'PATCH',
    `/files/${FILE}/tags/`,
    { add: ['x'.repeat(101)] },
    400,
    { add: { 0: ['Tag too long: 101 chars (max 100).'] } }
  ],
  ['PATCH', `/files/${FILE}/tags/`, { add: 'cat' }, 400, { add: [NOT_A_LIST] }],
  [
    'PATCH',
    `/files/${FILE}/tags/`,
    { add: TOO_MANY },
    400,
    // The file's own tags count too.
    { detail: expect.stringMatching(/^Too many tags: \d+ \(max 50\)\.$/) }
  ],
  [
    'PUT',
    `/files/${FILE}/tags/`,
    { tags: TOO_MANY },
    400,
    { tags: ['Too many tags: 51 (max 50).'] }
  ],
  ['PUT', '/files/storage/', {}, 400, { detail: 'Expected list of UUIDs.' }],
  [
    'PUT',
    '/files/storage/',
    [],
    400,
    { detail: 'List of UUIDs can not be empty.' }
  ],
  [
    'PUT',
    '/files/storage/',
    Array.from({ length: 101 }, (_, index) => `nope-${index}`),
    400,
    { detail: 'Maximum UUIDs per request is exceeded. The limit is 100.' }
  ],
  [
    'PUT',
    '/files/storage/',
    ['nope', UNKNOWN],
    200,
    {
      status: 'ok',
      problems: { nope: 'Invalid', [UNKNOWN]: 'Missing in the project' },
      result: []
    }
  ],
  [
    'POST',
    '/files/local_copy/',
    {},
    400,
    { detail: '"source" parameter is required.' }
  ],
  [
    'POST',
    '/files/local_copy/',
    { source: 'nope' },
    400,
    { detail: 'Bad "source" parameter. Use UUID or CDN URL.' }
  ],
  ['POST', '/files/local_copy/', { source: UNKNOWN }, 404, NOT_FOUND],
  [
    'GET',
    '/files/?limit=1&ordering=size',
    undefined,
    400,
    { detail: 'ordering `size` is not supported' }
  ],
  [
    'GET',
    '/files/?limit=1&stored=maybe',
    undefined,
    400,
    { detail: '"stored" parameter should be "true" or "false".' }
  ],
  [
    'GET',
    '/files/?limit=1&removed=maybe',
    undefined,
    400,
    { detail: '"removed" parameter should be "true" or "false".' }
  ],
  [
    'GET',
    '/files/?limit=1&from=nope',
    undefined,
    400,
    { detail: "'nope' is not valid iso8601 datetime." }
  ]
])('%s %s %j', async (method, path, body, status, expected) => {
  const actual = await request(method, path, body)
  // A list that wasn't refused after all: its files are nobody's business.
  if (actual.body?.results) actual.body = 'a page'
  expect(actual).toEqual({ status, body: expected })
})

it.each<[string, unknown, unknown]>([
  ['', {}, NO_CRITERION],
  ['', { query: 'abc' }, { query: ['Must be at least 4 characters.'] }],
  ['', { query: 5 }, { query: ['Must be at least 4 characters.'] }],
  [
    '',
    { phrase: { original_filename: 'abc' } },
    { phrase: { original_filename: ['Must be at least 4 characters.'] } }
  ],
  ['', { phrase: {} }, NO_CRITERION],
  [
    '',
    { phrase: 'text' },
    {
      phrase: {
        non_field_errors: ['Invalid data. Expected a dictionary, but got str.']
      }
    }
  ],
  ['', { phrase: { nope: 'text' } }, NO_CRITERION],
  ['', { exact: {} }, NO_CRITERION],
  [
    '',
    { exact: { uuid: [] } },
    { exact: { uuid: ['Ensure this field has at least 1 elements.'] } }
  ],
  ['', { exact: { uuid: 'x' } }, { exact: { uuid: [NOT_A_LIST] } }],
  [
    '',
    { exact: { uuid: ['nope'] } },
    { exact: { uuid: { 0: ['Must be a valid UUID.'] } } }
  ],
  ['', { exact: { nope: ['x'] } }, NO_CRITERION],
  [
    '',
    {
      phrase: { original_filename: 'invoice' },
      exact: { original_filename: ['invoice.pdf'] }
    },
    {
      non_field_errors: [
        "Fields cannot appear in both phrase and exact: ['original_filename']."
      ]
    }
  ],
  ['', { size: {} }, { size: NO_OPERATOR }],
  [
    '',
    { size: 5 },
    {
      size: {
        non_field_errors: ['Invalid data. Expected a dictionary, but got int.']
      }
    }
  ],
  [
    '',
    { size: { gt: 'x' } },
    { size: { gt: ['A valid integer is required.'] } }
  ],
  ['', { size: { nope: 5 } }, { size: NO_OPERATOR }],
  ['', { datetime_uploaded: {} }, { datetime_uploaded: NO_OPERATOR }],
  [
    '',
    { datetime_uploaded: { gt: 'x' } },
    {
      datetime_uploaded: {
        gt: [
          'Datetime has wrong format. Use one of these formats instead: YYYY-MM-DDThh:mm[:ss[.uuuuuu]][+HH:MM|-HH:MM|Z].'
        ]
      }
    }
  ],
  ['', { is_image: 'yes' }, { is_image: 'Must be a boolean value.' }],
  // Not given, just like a missing one.
  ['', { is_image: null }, NO_CRITERION],
  ['', { size: { gt: null } }, { size: NO_OPERATOR }],
  ['', { datetime_uploaded: { lt: null } }, { datetime_uploaded: NO_OPERATOR }],
  ['', { tags: { any: ['two words'] } }, { tags: { any: [`['${BAD_TAG}']`] } }],
  [
    '',
    { tags: { any: ['x'.repeat(101)] } },
    {
      tags: {
        any: { 0: ['Ensure this field has no more than 100 characters.'] }
      }
    }
  ],
  [
    '',
    { phrase: { metadata: 'value' }, exact: { 'metadata[key]': ['value'] } },
    {
      non_field_errors: [
        "Fields cannot appear in both phrase and exact: ['metadata']."
      ]
    }
  ],
  [
    '',
    { fuzziness: 'maybe', is_image: true },
    { fuzziness: ['Must be a valid boolean.'] }
  ],
  ['', { tags: {} }, NO_TAGS],
  ['', { tags: { any: [] } }, NO_TAGS],
  [
    '',
    { tags: { any: [' '] } },
    { tags: { any: { 0: ['This field may not be blank.'] } } }
  ],
  ['', { tags: { any: 'cat' } }, { tags: { any: [NOT_A_LIST] } }],
  [
    '',
    { tags: { any: Array.from({ length: 51 }, () => 'cat') } },
    { tags: { any: ['Ensure this field has no more than 50 elements.'] } }
  ],
  [
    '',
    { tags: { all: TOO_MANY } },
    { tags: { all: ['Ensure this field has no more than 50 elements.'] } }
  ],
  [
    '',
    { tags: { none: TOO_MANY } },
    { tags: { none: ['Ensure this field has no more than 50 elements.'] } }
  ],
  [
    '',
    { is_image: true, sort: [] },
    { sort: ['Ensure this field has at least 1 elements.'] }
  ],
  ['', { is_image: true, sort: 'size' }, { sort: [NOT_A_LIST] }],
  [
    '',
    { is_image: true, sort: ['nope'] },
    { sort: { 0: ['"nope" is not a valid choice.'] } }
  ],
  [
    '',
    { is_image: true, sort: ['size', '-size'] },
    { sort: ["Cannot use both directions for: ['size']."] }
  ],
  [
    '',
    { is_image: true, sort: ['size', 'size'] },
    { sort: ['Sort keys must be unique.'] }
  ],
  [
    '',
    {
      is_image: true,
      sort: ['size', 'score', 'datetime_uploaded', 'original_filename', '-size']
    },
    { sort: ['Ensure this field has no more than 4 elements.'] }
  ],
  [
    '?limit=0',
    { is_image: true },
    { limit: ['Ensure this value is greater than or equal to 1.'] }
  ],
  [
    '?limit=101',
    { is_image: true },
    { limit: ['Ensure this value is less than or equal to 100.'] }
  ],
  ['?limit=x', { is_image: true }, { limit: ['A valid integer is required.'] }],
  [
    '?offset=-1',
    { is_image: true },
    { offset: ['Ensure this value is greater than or equal to 0.'] }
  ],
  [
    '?limit=100&offset=901',
    { is_image: true },
    { offset: ['offset + limit must be <= 1000.'] }
  ],
  [
    '?limit=0',
    { query: 'abc' },
    { limit: ['Ensure this value is greater than or equal to 1.'] }
  ]
])('POST /files/search/%s %j', async (query, body, errors) => {
  const actual = await request('POST', `/files/search/${query}`, body)
  if (actual.body?.results) actual.body = 'a page'
  expect(actual).toEqual({ status: 400, body: errors })
})

it('answers JSON for any version, but not one it no longer has', async () => {
  const statuses: Record<string, number> = {}
  for (const accept of [
    'application/json',
    'Application/Vnd.Uploadcare-v0.7+JSON',
    '*/*',
    'text/html',
    'application/vnd.uploadcare-v0.1+json',
    'application/vnd.uploadcare-v0.9+json'
  ])
    statuses[accept] = (
      await request('GET', '/files/?limit=1', undefined, { accept })
    ).status
  expect(statuses).toEqual({
    'application/json': 200,
    'Application/Vnd.Uploadcare-v0.7+JSON': 200,
    '*/*': 200,
    'text/html': 406,
    'application/vnd.uploadcare-v0.1+json': 400,
    'application/vnd.uploadcare-v0.9+json': 406
  })
})

it('takes a limit that makes no sense for the default', async () => {
  const perPage: Record<string, number> = {}
  for (const limit of ['0', 'x', '1001'])
    perPage[limit] = (
      await request('GET', `/files/?limit=${limit}`)
    ).body.per_page
  expect(perPage).toEqual({ 0: 100, x: 100, 1001: 1000 })
})

it('refuses what it cannot answer in before it checks the key', async () => {
  expect(
    await request('GET', '/files/', undefined, {
      accept: 'text/html',
      authorization: ''
    })
  ).toEqual({
    status: 406,
    body: {
      detail:
        'Incorrect Accept header provided. Make sure to specify API version. Refer to REST API docs for details'
    }
  })
})

const queryOf = (link: string | null) =>
  link && [...new URL(link).searchParams.keys()].toSorted()

describe('pages', () => {
  it('links list pages by from and to', async () => {
    const first = await request('GET', '/files/?limit=1')
    expect(queryOf(first.body.next)).toEqual(['from', 'limit', 'offset'])
    const second = await request(
      'GET',
      new URL(first.body.next).pathname + new URL(first.body.next).search
    )
    expect(queryOf(second.body.previous)).toEqual(['limit', 'offset', 'to'])
    expect(second.body.results[0].uuid === first.body.results[0].uuid).toBe(
      false
    )
    expect(Object.keys(first.body).toSorted()).toEqual([
      'next',
      'per_page',
      'previous',
      'results',
      'total',
      'totals'
    ])
    // With both, only `to` counts.
    const to = new URL(second.body.previous).searchParams.get('to') ?? ''
    const both = await request(
      'GET',
      `/files/?limit=1&from=nonsense&to=${encodeURIComponent(to)}`
    )
    expect(both.body.results[0].uuid === first.body.results[0].uuid).toBe(true)
    // `from` alone starts at the same file, and so does the first file's date.
    const from = first.body.results[0].datetime_uploaded
    const alone = await request(
      'GET',
      `/files/?limit=1&from=${encodeURIComponent(from)}`
    )
    expect(alone.body.results[0].uuid === second.body.results[0].uuid).toBe(
      true
    )
  })

  it('counts only what a list can hold', async () => {
    await deleteFile()
    const countsOf = async (query: string) => {
      const { totals } = (await request('GET', `/files/?limit=1${query}`)).body
      return [totals.removed > 0, totals.stored > 0]
    }
    expect({
      default: await countsOf(''),
      all: await countsOf('&removed=all'),
      removed: await countsOf('&removed=true'),
      stored: await countsOf('&stored=1'),
      unstored: await countsOf('&stored=false')
    }).toEqual({
      default: [false, true],
      all: [true, true],
      removed: [true, false],
      stored: [false, true],
      unstored: [false, false]
    })
  })

  it('links search pages by offset, up to 1000 files', async () => {
    const body = { size: { gt: 0 }, sort: ['datetime_uploaded'] }
    const first = await request('POST', '/files/search/?limit=1', body)
    expect(queryOf(first.body.next)).toEqual(['limit', 'offset'])
    // A filter highlights nothing.
    expect(first.body.results[0].highlight).toEqual({})
    const second = await request(
      'POST',
      '/files/search/?limit=1&offset=1',
      body
    )
    expect(queryOf(second.body.previous)).toEqual(['limit', 'offset'])
    const last = await request(
      'POST',
      '/files/search/?limit=100&offset=900',
      body
    )
    expect(last.body.next).toBeNull()
  })

  it('answers a file with the same fields', async () => {
    const { body } = await request('GET', `/files/${FILE}/?include=appdata`)
    expect(Object.keys(body).toSorted()).toEqual([
      'appdata',
      'content_info',
      'datetime_removed',
      'datetime_stored',
      'datetime_uploaded',
      'is_image',
      'is_ready',
      'metadata',
      'mime_type',
      'original_file_url',
      'original_filename',
      'size',
      'tags',
      'url',
      'uuid',
      'variations'
    ])
  })
})

it('finds a file by a part of any word of its name, or by its uuid alone', async () => {
  // The regular expression sees only a part of the word that is marked in the
  // first two, so they are not the ones to take.
  for (const name of isReal
    ? []
    : ['summerParty.txt', 'éevening.txt', 'holiday.txt']) {
    const body = new FormData()
    body.set('UPLOADCARE_PUB_KEY', 'demopublickey')
    body.set('file', new Blob(['x']), name)
    await answer('https://upload.uploadcare.com/base/', {
      method: 'POST',
      body
    })
  }
  const word = /(?<!\p{L})(?:[a-z]{6,15}|[A-Z]{6,15})(?!\p{L})/u
  const { body: list } = await request('GET', '/files/?limit=1000')
  const file = list.results.find((each: { original_filename: string }) =>
    word.test(each.original_filename)
  )
  const [whole = ''] = word.exec(file?.original_filename ?? '') ?? []
  const part = whole.slice(1, 5)
  const search = async (body: object) =>
    (await request('POST', '/files/search/', body)).body
  const named = await search({
    phrase: { original_filename: `zqxjvkw ${part}` },
    exact: { uuid: [file?.uuid] }
  })
  const alone = await search({ query: file?.uuid })
  // Nothing about the file itself, in case this fails.
  expect({
    total: named.total,
    marksTheWholeWord:
      named.results[0]?.highlight.original_filename?.[0].includes(
        `<em>${whole}</em>`
      ),
    alone: [alone.total, alone.next, alone.results[0]?.uuid === file?.uuid]
  }).toEqual({
    total: 1,
    marksTheWholeWord: true,
    alone: [1, null, true]
  })
})

it('keeps the record of a deleted file, tags and metadata included', async () => {
  await deleteFile()
  const { body } = await request('GET', '/files/?removed=true&limit=1')
  const uuid = body.results[0]?.uuid ?? ''
  const info = await request('GET', `/files/${uuid}/`)
  expect([info.status, info.body.original_file_url]).toEqual([200, null])
  expect({
    tags: (await request('GET', `/files/${uuid}/tags/`)).status,
    metadata: (await request('GET', `/files/${uuid}/metadata/`)).status,
    // Refused, but for the value: the file is found.
    setTags: (await request('PATCH', `/files/${uuid}/tags/`, { add: TOO_MANY }))
      .status,
    setMetadata: (await request('PUT', `/files/${uuid}/metadata/key/`, ''))
      .status
  }).toEqual({ tags: 200, metadata: 200, setTags: 400, setMetadata: 400 })
})

it.each(['//example.invalid/files/', 'https://example.invalid/files/'])(
  'sends the keys nowhere but to the API: not to %s',
  async (path) => {
    await expect(request('GET', path)).rejects.toThrow('Not sending the keys')
  }
)

// Last: it reads what all the others sent.
it('sent every request to the API itself, and deleted nothing', () => {
  expect(sent.length).toBeGreaterThan(100)
  expect(new Set(sent.map((each) => each.origin))).toEqual(new Set([origin]))
  expect(new Set(sent.map(({ redirect }) => redirect))).toEqual(
    new Set(['error'])
  )
  expect(sent.filter(({ method }) => method === 'DELETE')).toEqual([])
})
