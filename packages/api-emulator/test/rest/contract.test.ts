import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createFetch, DEMO_IMAGE_UUID, resetSession } from '../../src/index.js'

/**
 * What the emulator shares with the real REST API, asserted the same way
 * against both; see `../contract.test.ts`. `npm run test:contract` sends these
 * to the real API, with the keys of rest-client's test project. Every request
 * either reads or is refused, so a run changes nothing in the project. Only
 * statuses, messages and the shape of an answer are compared, so a failure
 * prints nothing about the project's files.
 */

const isReal = process.env.CONTRACT_BASE_URL !== undefined
const {
  REST_CLIENT_DEFAULT_PUBLIC_KEY: publicKey,
  REST_CLIENT_DEFAULT_SECRET_KEY: secretKey
} = process.env
if (isReal && !(publicKey && secretKey))
  throw new Error(
    'CONTRACT_BASE_URL is set, but REST_CLIENT_DEFAULT_PUBLIC_KEY and REST_CLIENT_DEFAULT_SECRET_KEY are not'
  )

const send = isReal ? fetch : createFetch()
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
  const response = await send(new URL(path, 'https://api.uploadcare.com'), {
    method,
    headers: {
      accept: 'application/vnd.uploadcare-v0.7+json',
      authorization: AUTHORIZATION,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers
    },
    body: body === undefined ? null : JSON.stringify(body)
  })
  const text = await response.text()
  return { status: response.status, body: text && JSON.parse(text) }
}

beforeEach(() => {
  resetSession()
})

const NOT_FOUND = { detail: 'Not found.' }

it.each<[string, string, unknown, number, unknown]>([
  ['GET', `/files/${UNKNOWN}/`, undefined, 404, NOT_FOUND],
  ['GET', '/files/not-a-uuid/', undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/storage/`, undefined, 404, NOT_FOUND],
  ['DELETE', `/files/${UNKNOWN}/storage/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${UNKNOWN}/metadata/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${UNKNOWN}/metadata/key/`, undefined, 404, NOT_FOUND],
  ['GET', `/files/${LABELED}/metadata/no-such-key/`, undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/metadata/key/`, 'value', 404, NOT_FOUND],
  ['DELETE', `/files/${UNKNOWN}/metadata/key/`, undefined, 404, NOT_FOUND],
  ['DELETE', `/files/${LABELED}/metadata/no-such-key/`, undefined, 204, ''],
  ['PUT', `/files/${LABELED}/metadata/key/`, '', 400, 'empty value'],
  ['PUT', `/files/${LABELED}/metadata/key/`, 5, 400, 'number'],
  [
    'PUT',
    `/files/${LABELED}/metadata/key/`,
    'x'.repeat(513),
    400,
    'long value'
  ],
  ['PUT', `/files/${LABELED}/metadata/a%20b/`, 'value', 404, 'bad key'],
  [
    'PUT',
    `/files/${LABELED}/metadata/${'k'.repeat(65)}/`,
    'value',
    404,
    'long key'
  ],
  ['GET', `/files/${UNKNOWN}/tags/`, undefined, 404, NOT_FOUND],
  ['PUT', `/files/${UNKNOWN}/tags/`, { tags: [] }, 404, NOT_FOUND],
  ['PUT', `/files/${FILE}/tags/`, {}, 400, 'no tags'],
  ['PUT', `/files/${FILE}/tags/`, { tags: 'cat' }, 400, 'not a list'],
  ['PUT', `/files/${FILE}/tags/`, { tags: [5, null] }, 400, 'not strings'],
  ['PUT', `/files/${FILE}/tags/`, { tags: ['two words'] }, 400, 'bad tag'],
  ['PATCH', `/files/${FILE}/tags/`, { add: ['two words'] }, 400, 'bad tag'],
  ['PATCH', `/files/${FILE}/tags/`, { add: ['x'.repeat(101)] }, 400, 'long'],
  ['PATCH', `/files/${FILE}/tags/`, { add: 'cat' }, 400, 'not a list'],
  [
    'PATCH',
    `/files/${FILE}/tags/`,
    { add: Array.from({ length: 51 }, (_, index) => `t${index}`) },
    400,
    'too many'
  ],
  ['PUT', '/files/storage/', {}, 400, { detail: 'Expected list of UUIDs' }],
  [
    'PUT',
    '/files/storage/',
    [],
    400,
    { detail: 'List of UUIDs can not be empty' }
  ],
  [
    'DELETE',
    '/files/storage/',
    Array.from({ length: 101 }, () => UNKNOWN),
    400,
    { detail: 'Maximum UUIDs per request is exceeded. The limit is 100' }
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
  ['POST', '/files/local_copy/', {}, 400, 'no source'],
  ['POST', '/files/local_copy/', { source: 'nope' }, 400, 'bad source'],
  ['POST', '/files/local_copy/', { source: UNKNOWN }, 400, 'unknown source'],
  ['GET', '/files/?limit=0', undefined, 400, 'limit 0'],
  ['GET', '/files/?limit=1001', undefined, 400, 'limit 1001'],
  ['GET', '/files/?limit=x', undefined, 400, 'limit x'],
  ['GET', '/files/?limit=1&ordering=size', undefined, 400, 'ordering'],
  ['GET', '/files/?limit=1&stored=maybe', undefined, 400, 'stored'],
  ['GET', '/files/?limit=1&from=nope', undefined, 400, 'from']
])('%s %s %j', async (method, path, body, status, expected) => {
  const actual = await request(method, path, body)
  // A list that wasn't refused after all: its files are nobody's business.
  if (actual.body?.results) actual.body = 'a page'
  expect(actual).toEqual({ status, body: expected })
})

it.each<[string, unknown, unknown]>([
  [
    '',
    {},
    { non_field_errors: ['At least one search criterion must be specified.'] }
  ],
  ['', { query: 'abc' }, { query: ['Must be at least 4 characters.'] }],
  ['', { query: 5 }, 'query number'],
  [
    '',
    { phrase: { original_filename: 'abc' } },
    { phrase: { original_filename: ['Must be at least 4 characters.'] } }
  ],
  ['', { phrase: {} }, 'empty phrase'],
  ['', { phrase: 'text' }, 'phrase text'],
  ['', { phrase: { nope: 'text' } }, 'unknown phrase'],
  ['', { exact: {} }, 'empty exact'],
  ['', { exact: { uuid: [] } }, 'empty exact list'],
  ['', { exact: { uuid: 'x' } }, 'exact text'],
  ['', { exact: { uuid: ['nope'] } }, 'exact bad uuid'],
  ['', { exact: { nope: ['x'] } }, 'unknown exact'],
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
  ['', { size: {} }, 'empty size'],
  ['', { size: 5 }, 'size number'],
  ['', { size: { gt: 'x' } }, 'size gt x'],
  ['', { size: { nope: 5 } }, 'size unknown'],
  ['', { datetime_uploaded: {} }, 'empty date'],
  ['', { datetime_uploaded: { gt: 'x' } }, 'date gt x'],
  ['', { is_image: 'yes' }, { is_image: 'Must be a boolean value.' }],
  ['', { fuzziness: 'maybe', is_image: true }, 'fuzziness'],
  ['', { tags: {} }, 'empty tags'],
  ['', { tags: { any: [] } }, 'empty any'],
  ['', { tags: { any: [' '] } }, 'blank any'],
  ['', { tags: { any: 'cat' } }, 'any text'],
  [
    '',
    { tags: { any: Array.from({ length: 51 }, () => 'cat') } },
    { tags: { any: ['Ensure this field has no more than 50 elements.'] } }
  ],
  ['', { is_image: true, sort: [] }, 'empty sort'],
  ['', { is_image: true, sort: 'size' }, 'sort text'],
  [
    '',
    { is_image: true, sort: ['nope'] },
    { sort: { 0: ['"nope" is not a valid choice.'] } }
  ],
  [
    '',
    { is_image: true, sort: ['size', '-size'] },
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
  ['?include=nope', { is_image: true }, 'include'],
  ['?limit=0', { query: 'abc' }, 'both']
])('POST /files/search/%s %j', async (query, body, errors) => {
  const actual = await request('POST', `/files/search/${query}`, body)
  if (actual.body?.results) actual.body = 'a page'
  expect(actual).toEqual({ status: 400, body: errors })
})

it('refuses a request for no version of the API', async () => {
  const accept = async (value: string) =>
    (await request('GET', '/files/?limit=1', undefined, { accept: value }))
      .status
  expect(await accept('application/json')).toBe(406)
  expect(await accept('*/*')).toBe(406)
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
    // `from` alone starts at the same file: rest-client drops `offset`.
    const from = new URL(first.body.next).searchParams.get('from') ?? ''
    const alone = await request(
      'GET',
      `/files/?limit=1&from=${encodeURIComponent(from)}`
    )
    expect(alone.body.results[0].uuid === second.body.results[0].uuid).toBe(
      true
    )
  })

  it('links search pages by offset, up to 1000 files', async () => {
    const body = { size: { gt: 0 }, sort: ['datetime_uploaded'] }
    const first = await request('POST', '/files/search/?limit=1', body)
    expect(queryOf(first.body.next)).toEqual(['limit', 'offset'])
    expect('highlight' in first.body.results[0]).toBe(false)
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
    expect(body.appdata).toEqual({})
  })
})

describe('a deleted file', () => {
  let uuid: string
  beforeAll(async () => {
    const { body } = await request('GET', '/files/?removed=true&limit=1')
    uuid = body.results[0]?.uuid ?? ''
  })
  it('keeps its record, but not its tags and metadata', async () => {
    const info = await request('GET', `/files/${uuid}/`)
    expect([info.status, info.body.original_file_url]).toEqual([200, null])
    expect((await request('GET', `/files/${uuid}/tags/`)).status).toBe(404)
    expect((await request('GET', `/files/${uuid}/metadata/`)).status).toBe(404)
  })
})
