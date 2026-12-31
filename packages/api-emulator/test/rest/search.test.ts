import { beforeEach, expect, it } from 'vitest'
import { DEMO_FILES, resetSession } from '../../src/index.js'
import { rest, upload } from '../emulator.js'

type Page = {
  next: string | null
  previous: string | null
  total: number
  per_page: number
  results: {
    uuid: string
    original_filename: string
    datetime_uploaded: string
    highlight?: unknown
  }[]
}

const files: Record<'cat' | 'dog' | 'report', string> = {
  cat: '',
  dog: '',
  report: ''
}
const BY_DATE = { sort: ['datetime_uploaded'] }

beforeEach(async () => {
  resetSession()
  files.cat = await upload({
    name: 'holiday-photo.jpg',
    fields: { tags: 'cat,outdoor', 'metadata[camera]': 'Canon EOS' }
  })
  files.dog = await upload({
    name: 'Photographer.jpg',
    fields: { tags: 'dog,outdoor' }
  })
  files.report = await upload({
    name: 'a.pdf',
    type: 'application/pdf',
    bytes: new Uint8Array(500),
    fields: { tags: 'archived' }
  })
})

const search = async (body: object, query = '') =>
  (await rest<Page>('POST', `/files/search/${query}`, { body })).body

const nameOf = (uuid: string) =>
  Object.entries(files).find(([, value]) => value === uuid)?.[0] ?? 'demo'

const found = async (body: object) =>
  (await search({ ...BY_DATE, ...body })).results
    .map(({ uuid }) => nameOf(uuid))
    .filter((name) => name !== 'demo')

it.each<[object, string[]]>([
  [{ query: 'photo' }, ['cat', 'dog']],
  [{ query: 'photo holiday' }, ['cat']],
  [{ query: 'canon' }, ['cat']],
  [{ query: 'application' }, ['report']],
  [{ query: 'nothing' }, []],
  [{ phrase: { original_filename: 'PHOTO' } }, ['cat', 'dog']],
  [{ phrase: { original_filename: 'photo', metadata: 'canon' } }, ['cat']],
  [{ phrase: { metadata: 'camera' } }, ['cat']],
  [
    { exact: { original_filename: ['a.pdf', 'Photographer.jpg'] } },
    ['dog', 'report']
  ],
  [{ exact: { original_filename: ['photo'] } }, []],
  [{ exact: { detected_mime_type: ['application/pdf'] } }, ['report']],
  [{ exact: { 'metadata[camera]': ['Canon EOS'] } }, ['cat']],
  [{ exact: { 'metadata[camera]': ['Canon'] } }, []],
  [{ size: { gte: 500, lt: 501 } }, ['report']],
  [{ size: { gt: 500 } }, []],
  [{ is_image: false }, ['report']],
  [{ is_image: true, tags: { none: ['nope'] } }, ['cat', 'dog']],
  [{ tags: { any: ['CAT ', 'dog'] } }, ['cat', 'dog']],
  [{ tags: { all: ['outdoor', 'dog'] } }, ['dog']],
  [{ tags: { any: ['cat', 'archived'], none: ['outdoor'] } }, ['report']],
  [{ query: 'photo', tags: { any: ['dog'] } }, ['dog']]
])('finds by %j', async (body, expected) => {
  expect(await found(body)).toEqual(expected)
})

it('finds by exact uuid, and by upload date to the microsecond', async () => {
  expect(await found({ exact: { uuid: [files.dog] } })).toEqual(['dog'])
  const [dog] = (await search({ exact: { uuid: [files.dog] } })).results
  const at = dog?.datetime_uploaded
  expect(await found({ datetime_uploaded: { gt: at } })).toEqual(['report'])
  expect(await found({ datetime_uploaded: { gte: at, lte: at } })).toEqual([
    'dog'
  ])
})

it('puts the file whose uuid the query is first', async () => {
  const other = await upload({ name: `${files.report}.jpg` })
  expect(
    (await search({ query: files.report })).results.map(({ uuid }) => uuid)
  ).toEqual([files.report, other])
})

it('highlights what a full-text condition matched, and nothing else', async () => {
  const { results } = await search({ query: 'photo', ...BY_DATE })
  expect(results.map(({ highlight }) => highlight)).toEqual([
    { original_filename: ['holiday-<em>photo</em>.jpg'] },
    { original_filename: ['<em>Photo</em>grapher.jpg'] }
  ])
  expect(
    (await search({ phrase: { metadata: 'canon' } })).results
  ).toMatchObject([
    { highlight: { metadata: { camera: '<em>Canon</em> EOS' } } }
  ])
  expect((await search({ size: { gt: 100 } })).results[0]).toHaveProperty(
    'highlight',
    {}
  )
})

it('sorts by several keys', async () => {
  const { results } = await search({
    tags: { any: ['outdoor', 'archived'] },
    sort: ['-size', 'original_filename']
  })
  expect(results.map((file) => file.original_filename)).toEqual([
    'a.pdf',
    'Photographer.jpg',
    'holiday-photo.jpg'
  ])
})

it('pages by limit and offset', async () => {
  const body = { size: { gt: 0 }, ...BY_DATE }
  const total = DEMO_FILES.length + 3
  const first = await search(body, '?limit=5')
  expect(first).toMatchObject({
    next: 'https://api.uploadcare.com/files/search/?limit=5&offset=5',
    previous: null,
    total,
    per_page: 5
  })
  const second = await search(body, new URL(first.next ?? '').search)
  expect(second).toMatchObject({
    next: null,
    previous: 'https://api.uploadcare.com/files/search/?limit=5&offset=0',
    total
  })
  expect(
    new Set([...first.results, ...second.results].map(({ uuid }) => uuid)).size
  ).toBe(total)
  expect(await search(body)).toMatchObject({ per_page: 20 })
})

it.each<[object, string, unknown]>([
  [
    {},
    '',
    { non_field_errors: ['At least one search criterion must be specified.'] }
  ],
  [{ query: 'abc' }, '', { query: ['Must be at least 4 characters.'] }],
  [
    { phrase: { original_filename: 'abc' } },
    '',
    { phrase: { original_filename: ['Must be at least 4 characters.'] } }
  ],
  [
    {
      phrase: { original_filename: 'invoice' },
      exact: { original_filename: ['invoice.pdf'] }
    },
    '',
    {
      non_field_errors: [
        "Fields cannot appear in both phrase and exact: ['original_filename']."
      ]
    }
  ],
  [
    { is_image: true, sort: ['size', '-size'] },
    '',
    { sort: ["Cannot use both directions for: ['size']."] }
  ],
  [
    { is_image: true },
    '?limit=100&offset=901',
    { offset: ['offset + limit must be <= 1000.'] }
  ],
  ...['any', 'all', 'none'].map((name): [object, string, unknown] => [
    { tags: { [name]: Array.from({ length: 51 }, () => 'cat') } },
    '',
    {
      tags: { [name]: ['Ensure this field has no more than 50 elements.'] }
    }
  ])
])('refuses %j %s', async (body, query, errors) => {
  expect(await rest('POST', `/files/search/${query}`, { body })).toEqual({
    status: 400,
    body: errors
  })
})

it.each([
  { tags: { any: [] } },
  { tags: { any: 'cat' } },
  { size: {} },
  { size: 5 },
  { size: { gt: 'x' } },
  { datetime_uploaded: { gt: 'yesterday' } },
  { is_image: 'yes' },
  { exact: { uuid: [] } },
  { is_image: true, sort: ['nope'] },
  { is_image: true, sort: ['size', 'score', '-size', '-score', 'size'] }
])('refuses %j too', async (body) => {
  expect((await rest('POST', '/files/search/', { body })).status).toBe(400)
})

it('indexes at once by default, and lags for the searches a test asks for', async () => {
  const session = resetSession()
  session.use('searchLag', { times: 2 })
  const uuid = await upload({ fields: { tags: 'fresh' } })
  const body = { tags: { any: ['fresh'] } }

  expect((await search(body)).total).toBe(0)
  // A refused search doesn't use one up.
  await rest('POST', '/files/search/', { body: {} })
  expect((await search(body)).total).toBe(0)
  expect((await search(body)).results).toMatchObject([{ uuid }])
})

it('counts a deleted file while the index lags, so a page can be empty', async () => {
  const session = resetSession()
  const first = await upload({ fields: { tags: 'x' } })
  const second = await upload({ fields: { tags: 'x' } })
  session.use('searchLag')
  await rest('DELETE', `/files/${first}/storage/`)
  const body = { tags: { any: ['x'] }, ...BY_DATE }

  expect(await search(body, '?limit=1')).toMatchObject({
    total: 2,
    next: expect.any(String),
    results: []
  })
  expect(await search(body, '?limit=1')).toMatchObject({
    total: 1,
    next: null,
    results: [{ uuid: second }]
  })
})

it('stops lagging on reset, and refuses a times that is not a count', async () => {
  resetSession().use('searchLag', { times: 5 })
  const session = resetSession()
  await upload({ fields: { tags: 'fresh' } })
  expect((await search({ tags: { any: ['fresh'] } })).total).toBe(1)
  expect(() => session.use('searchLag', { times: 0 })).toThrow(TypeError)
})
