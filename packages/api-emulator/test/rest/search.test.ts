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
  // Any of the words will do, and one under 4 characters finds nothing.
  [{ query: 'photo canon nothing' }, ['cat', 'dog']],
  [{ query: 'a photo' }, ['cat', 'dog']],
  [{ query: 'a.pdf' }, []],
  [{ phrase: { original_filename: 'holiday application' } }, ['cat']],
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

it.each([
  { phrase: { constructor: 'test' } },
  { size: { constructor: 42 } },
  { exact: { constructor: ['x'] } }
])('ignores the inherited names in %j', async (body) => {
  expect((await rest('POST', '/files/search/', { body })).status).toBe(400)
})

it('answers the one file whose uuid the query is, even while the index lags', async () => {
  resetSession().use('searchLag', { times: 1 })
  const uuid = await upload()
  await upload({ name: `${uuid}.jpg` })
  expect(await search({ query: uuid })).toMatchObject({
    total: 1,
    next: null,
    results: [{ uuid, highlight: {} }]
  })
  // That took none of the searches the index lags for.
  expect(
    (await search({ is_image: true })).results.map((file) => file.uuid)
  ).not.toContain(uuid)
  // With another criterion it is a query like any other, best match first.
  const { results } = await search({ query: uuid, is_image: true })
  expect(results[0]?.uuid).toBe(uuid)
})

it('searches for a uuid past the first result', async () => {
  const uuid = await upload()
  const named = await upload({ name: `${uuid}.jpg` })
  const { total, results } = await search({ query: uuid }, '?offset=1')
  expect([total, results.map((file) => file.uuid)]).toEqual([2, [named]])
})

it('splits a name at its case and digits, too', async () => {
  const uuid = await upload({ name: 'IMG2026summerParty.jpg' })
  const highlightOf = async (query: string) =>
    (await search({ query, tags: { none: ['x'] } })).results
      .filter((file) => file.uuid === uuid)
      .map(({ highlight }) => highlight)
  expect(await highlightOf('part')).toEqual([
    { original_filename: ['IMG2026summer<em>Party</em>.jpg'] }
  ])
  expect(await highlightOf('2026')).toEqual([
    { original_filename: ['IMG<em>2026</em>summerParty.jpg'] }
  ])
  expect(await highlightOf('summerparty')).toEqual([])
})

it('highlights what a full-text condition matched, and nothing else', async () => {
  const { results } = await search({ query: 'photo', ...BY_DATE })
  expect(results.map(({ highlight }) => highlight)).toEqual([
    { original_filename: ['holiday-<em>photo</em>.jpg'] },
    { original_filename: ['<em>Photographer</em>.jpg'] }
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

it('sorts files that are equal by uuid', async () => {
  const { results } = await search({ is_image: true })
  const uuids = results.map(({ uuid }) => uuid)
  expect(uuids).toEqual(uuids.toSorted())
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

it('leaves a deleted file out while the index lags, so a page can be empty', async () => {
  const session = resetSession()
  const first = await upload({ fields: { tags: 'x' } })
  const second = await upload({ fields: { tags: 'x' } })
  await upload({ fields: { tags: 'x' } })
  session.use('searchLag')
  await rest('DELETE', `/files/${first}/storage/`)
  const body = { tags: { any: ['x'] }, ...BY_DATE }

  expect(await search(body, '?limit=1')).toMatchObject({
    total: 2,
    next: expect.any(String),
    results: []
  })
  expect(await search(body, '?limit=1')).toMatchObject({
    total: 2,
    results: [{ uuid: second }]
  })
})

it('takes a deleted file off the total of its own page only', async () => {
  const session = resetSession()
  const first = await upload({ fields: { tags: 'x' } })
  const second = await upload({ fields: { tags: 'x' } })
  session.use('searchLag', { times: 2 })
  await rest('DELETE', `/files/${first}/storage/`)
  const body = { tags: { any: ['x'] }, ...BY_DATE }

  // Nothing says that there is another page.
  expect(await search(body, '?limit=1')).toMatchObject({
    total: 1,
    next: null,
    results: []
  })
  expect(await search(body, '?limit=1&offset=1')).toMatchObject({
    total: 2,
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
