import { beforeEach, expect, it } from 'vitest'
import { DEMO_FILES, handle, resetSession } from '../../src/index.js'
import {
  ACCEPT,
  call,
  callRest,
  createGroup,
  rest,
  upload
} from '../emulator.js'

type File = {
  uuid: string
  datetime_uploaded: string
  datetime_removed: string | null
}
type List = {
  next: string | null
  previous: string | null
  total: number
  totals: { removed: number; stored: number; unstored: number }
  per_page: number
  results: File[]
}

const UNKNOWN = '00000000-0000-4000-8000-00000000ffff'
const NOT_FOUND = { status: 404, body: { detail: 'Not found.' } }

beforeEach(() => resetSession())

const uuidsOf = (list: { results: { uuid: string }[] }) =>
  list.results.map(({ uuid }) => uuid)

it('answers an uploaded file with its metadata and tags', async () => {
  const uuid = await upload({
    name: 'a b.jpg',
    fields: { 'metadata[userId]': '1', tags: 'Cat, animal,cat' }
  })

  expect(await rest('GET', `/files/${uuid}/`)).toEqual({
    status: 200,
    body: {
      uuid,
      original_filename: 'a b.jpg',
      size: 13,
      mime_type: 'image/jpeg',
      is_image: true,
      is_ready: true,
      datetime_uploaded: expect.stringMatching(
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/
      ),
      datetime_stored: expect.any(String),
      datetime_removed: null,
      url: `https://api.uploadcare.com/files/${uuid}/`,
      original_file_url: `https://ucarecdn.com/${uuid}/ab.jpg`,
      variations: null,
      content_info: {
        mime: { mime: 'image/jpeg', type: 'image', subtype: 'jpeg' },
        image: expect.objectContaining({ width: 1, height: 1, format: 'JPEG' })
      },
      metadata: { userId: '1' },
      tags: ['cat', 'animal']
    }
  })
})

it('keeps the metadata and tags of from_url and multipart uploads', async () => {
  const query = new URLSearchParams({
    pub_key: 'demopublickey',
    source_url: 'https://ucarecdn.com/a.jpg',
    'metadata[from]': 'url',
    tags: 'url'
  })
  await call(`https://upload.uploadcare.com/from_url/?${query}`, {
    method: 'POST'
  })
  const form = new FormData()
  for (const [name, value] of Object.entries({
    UPLOADCARE_PUB_KEY: 'demopublickey',
    filename: 'big.bin',
    size: '10000000',
    content_type: 'application/octet-stream',
    'metadata[from]': 'multipart',
    tags: 'multipart'
  }))
    form.set(name, value)
  const start = await call('https://upload.uploadcare.com/multipart/start/', {
    method: 'POST',
    body: form
  })
  const { uuid, parts } = (await start.json()) as {
    uuid: string
    parts: string[]
  }
  for (const part of parts) await call(part, { method: 'PUT', body: 'x' })
  const complete = new FormData()
  complete.set('UPLOADCARE_PUB_KEY', 'demopublickey')
  complete.set('uuid', uuid)
  await call(
    'https://upload.uploadcare.com/multipart/complete/',
    { method: 'POST', body: complete },
    { offSpec: 'image_info: null, which the spec cannot express' }
  )

  const { body } = await rest<List>(
    'GET',
    '/files/?ordering=-datetime_uploaded'
  )
  expect(body.results.slice(0, 2)).toMatchObject([
    { uuid, metadata: { from: 'multipart' }, tags: ['multipart'] },
    { metadata: { from: 'url' }, tags: ['url'] }
  ])
})

it.each([
  [
    Array.from({ length: 51 }, (_, index) => `t${index}`).join(),
    'Too many tags: 51 (max 50).'
  ],
  ['cat,,dog', 'Tag may not be blank.']
])('refuses an upload with the tags %s', async (tags, content) => {
  await expect(upload({ fields: { tags } })).rejects.toThrow()
  const session = resetSession()
  const form = new FormData()
  form.set('UPLOADCARE_PUB_KEY', 'demopublickey')
  form.set('file', new Blob(['x']), 'a')
  form.set('tags', tags)
  const response = await handle(
    new Request('https://upload.uploadcare.com/base/?jsonerrors=1', {
      method: 'POST',
      body: form
    })
  )
  expect(await response?.json()).toEqual({
    error: {
      status_code: 400,
      content,
      error_code: 'UploadViewsError'
    }
  })
  expect(session.files.size).toBe(DEMO_FILES.length)
})

it('adds appdata only when asked, and answers what a test put there', async () => {
  const session = resetSession()
  const uuid = await upload()
  expect((await rest('GET', `/files/${uuid}/`)).body).not.toHaveProperty(
    'appdata'
  )
  const file = session.files.get(uuid)
  const scan = {
    version: '0.105.1',
    datetime_created: '2026-01-01T00:00:00Z',
    datetime_updated: '2026-01-01T00:00:00Z',
    data: { infected: false }
  }
  if (file) file.appdata = { uc_clamav_virus_scan: scan }
  for (const include of ['appdata', 'other, appdata'])
    expect(
      (await rest('GET', `/files/${uuid}/?include=${include}`)).body
    ).toHaveProperty('appdata', { uc_clamav_virus_scan: scan })
})

it.each(['storage/', 'metadata/key/'])(
  'answers 404 to a DELETE of the %s of an unknown file',
  async (suffix) => {
    const answer = await rest('DELETE', `/files/${UNKNOWN}/${suffix}`, {
      offSpec: 'the spec has no 404 for metadata; the real API does'
    })
    expect(answer).toEqual(NOT_FOUND)
  }
)

it('stores, deletes and brings back a file', async () => {
  const uuid = await upload({ fields: { UPLOADCARE_STORE: '0' } })
  const path = `/files/${uuid}/storage/`
  expect((await rest('GET', `/files/${uuid}/`)).body.datetime_stored).toBeNull()

  const stored = await rest('PUT', path)
  expect(stored.body.datetime_stored).toEqual(expect.any(String))
  // Again: it stays stored since then.
  expect(await rest('PUT', path)).toEqual(stored)

  const deleted = await rest('DELETE', path)
  expect(deleted.body).toMatchObject({
    datetime_removed: expect.any(String),
    datetime_stored: null,
    original_file_url: null
  })
  // The record stays; the file is gone from everywhere else.
  expect(await rest('GET', `/files/${uuid}/`)).toEqual(deleted)
  expect((await rest('GET', `/files/${uuid}/tags/`)).status).toBe(200)
  expect((await call(`https://ucarecdn.com/${uuid}/`)).status).toBe(404)
  expect(
    (
      await call(
        `https://upload.uploadcare.com/info/?pub_key=demopublickey&file_id=${uuid}`
      )
    ).status
  ).toBe(404)
  // Again: the same record.
  expect(await rest('DELETE', path)).toEqual(deleted)

  expect((await rest('PUT', path)).body).toMatchObject({
    datetime_removed: null,
    datetime_stored: expect.any(String)
  })
  expect((await call(`https://ucarecdn.com/${uuid}/`)).status).toBe(200)
})

it('leaves null in a group for a deleted member', async () => {
  const uuids = [await upload(), await upload()]
  const group = (await (await createGroup(uuids)).json()) as { id: string }
  await rest('DELETE', `/files/${uuids[0]}/storage/`)
  const info = await call(
    `https://upload.uploadcare.com/group/info/?pub_key=demopublickey&group_id=${group.id}`
  )
  expect(await info.json()).toMatchObject({
    files: [null, { uuid: uuids[1] }]
  })
})

it('names even a uuid that JavaScript objects have a meaning for', async () => {
  const { body } = await rest('PUT', '/files/storage/', {
    body: ['__proto__']
  })
  expect(JSON.stringify(body.problems)).toBe('{"__proto__":"Invalid"}')
})

it('stores and deletes in batches, naming the uuids it could not', async () => {
  const uuids = [await upload(), await upload()]
  for (const method of ['PUT', 'DELETE']) {
    const { body } = await rest<{
      status: string
      problems: Record<string, string>
      result: File[]
    }>(method, '/files/storage/', { body: [...uuids, 'nope', UNKNOWN] })
    expect(body.status).toBe('ok')
    expect(body.problems).toMatchObject({ nope: 'Invalid' })
    expect(Object.keys(body.problems)).toEqual(['nope', UNKNOWN])
    expect(body.result.map(({ uuid }) => uuid)).toEqual(uuids)
    expect(body.result.every((file) => file.datetime_removed !== null)).toBe(
      method === 'DELETE'
    )
  }
})

it.each([
  ['a uuid', (uuid: string) => uuid],
  ['a CDN URL', (uuid: string) => `https://ucarecdn.com/${uuid}/-/preview/`]
])('copies a file by %s, with metadata of its own', async (_, sourceOf) => {
  const uuid = await upload({
    fields: { 'metadata[a]': 'original', tags: 'cat' }
  })

  const { status, body } = await rest<{ type: string; result: File }>(
    'POST',
    '/files/local_copy/',
    { body: { source: sourceOf(uuid), store: true, metadata: { b: 'copy' } } }
  )

  expect(status).toBe(201)
  expect(body).toMatchObject({
    type: 'file',
    result: { size: 0, mime_type: 'application/octet-stream' }
  })
  expect(body.result.uuid).not.toBe(uuid)
  expect((await rest('GET', `/files/${body.result.uuid}/`)).body).toMatchObject(
    {
      size: 13,
      mime_type: 'image/jpeg',
      original_filename: 'a.jpg',
      datetime_stored: expect.any(String),
      metadata: { b: 'copy' }
    }
  )
})

it('leaves a copy temporary unless asked', async () => {
  const { body } = await rest<{ result: { datetime_stored: unknown } }>(
    'POST',
    '/files/local_copy/',
    { body: { source: await upload() } }
  )
  expect(body.result.datetime_stored).toBeNull()
})

it.each(['datetime_uploaded', '-datetime_uploaded'])(
  'pages through %s with from, and back with to',
  async (ordering) => {
    for (let index = 0; index < 3; index += 1) await upload()
    const all = await rest<List>('GET', `/files/?ordering=${ordering}`)
    expect(all.body).toMatchObject({
      next: null,
      previous: null,
      total: DEMO_FILES.length + 3,
      per_page: 100
    })

    const pages: List[] = []
    let path: string | null = `/files/?limit=3&ordering=${ordering}`
    while (path) {
      const { body: page }: { body: List } = await rest<List>('GET', path)
      pages.push(page)
      path = page.next
    }
    expect(pages.map((page) => page.results.length)).toEqual([3, 3, 1])
    expect(pages.flatMap(uuidsOf)).toEqual(uuidsOf(all.body))

    const back = await rest<List>('GET', pages[2]?.previous ?? '')
    expect(uuidsOf(back.body)).toEqual(pages[1] && uuidsOf(pages[1]))
    const forward = await rest<List>('GET', back.body.next ?? '')
    expect(forward.body.results).toEqual(pages[2]?.results)
  }
)

it('starts a page after from, and ends it before to', async () => {
  const uuids = [await upload(), await upload(), await upload()]
  const all = (await rest<List>('GET', '/files/')).body.results
  const at = all.find(({ uuid }) => uuid === uuids[1])?.datetime_uploaded ?? ''
  const list = async (query: Record<string, string>) =>
    uuidsOf(
      (await rest<List>('GET', `/files/?${new URLSearchParams(query)}`)).body
    )
  expect(await list({ from: at })).toEqual([uuids[2]])
  expect(await list({ to: at, limit: '1' })).toEqual([uuids[0]])
  expect(
    await list({ to: at, limit: '1', ordering: '-datetime_uploaded' })
  ).toEqual([uuids[2]])
  // With both, only `to` counts, whatever `from` is.
  for (const from of [at, 'nonsense'])
    expect(await list({ from, to: at, limit: '1' })).toEqual([uuids[0]])
})

it('filters the list by stored and removed, and counts what it can hold', async () => {
  const temporary = await upload({ fields: { UPLOADCARE_STORE: '0' } })
  const removed = await upload()
  await rest('DELETE', `/files/${removed}/storage/`)
  const list = async (query: string) =>
    (await rest<List>('GET', `/files/?${query}`)).body

  expect(await list('stored=false')).toMatchObject({
    total: 1,
    totals: { removed: 0, stored: 0, unstored: 1 },
    results: [{ uuid: temporary }]
  })
  expect(await list('removed=true')).toMatchObject({
    totals: { removed: 1, stored: 0, unstored: 0 },
    results: [{ uuid: removed }]
  })
  expect(await list('stored=1')).toMatchObject({
    total: DEMO_FILES.length,
    totals: { removed: 0, stored: DEMO_FILES.length, unstored: 0 }
  })
  expect(uuidsOf(await list('stored=true'))).toEqual(DEMO_FILES)
  expect(await list('removed=all')).toMatchObject({
    total: DEMO_FILES.length + 2,
    totals: { removed: 1, stored: DEMO_FILES.length, unstored: 1 }
  })
  expect((await list('removed=true&stored=true')).total).toBe(0)
})

it.each([
  [undefined, 'Authentication credentials were not provided.'],
  ['Bearer x', 'Authentication credentials were not provided.'],
  ['Uploadcare', 'Incorrect authentication credentials.'],
  ['Uploadcare.Simple nokeys', 'Incorrect authentication credentials.'],
  ['Uploadcare.Simple nosuchkey:x', 'Public key nosuchkey not found.'],
  ['Uploadcare nosuchkey:x', 'Public key nosuchkey not found.'],
  ['Uploadcare.Simple demopublickey:', 'Secret key not found.'],
  [
    'Uploadcare demopublickey:',
    'Invalid signature. Please check your secret key.'
  ]
])('answers 401 to Authorization: %s', async (authorization, detail) => {
  const response = await call('https://api.uploadcare.com/files/', {
    headers: { accept: ACCEPT, ...(authorization ? { authorization } : {}) }
  })
  expect(response.status).toBe(401)
  expect(await response.json()).toEqual({ detail })
})

it('takes a signed request, and one for a project a preset named', async () => {
  const uuid = '11111111-1111-4111-8111-111111111111'
  resetSession().use('storedFile', { uuid, publicKey: 'other' })
  const asOther = { authorization: 'Uploadcare other:signature' }
  expect(
    (await rest('GET', `/files/${uuid}/`, { headers: asOther })).status
  ).toBe(200)
  expect(await rest('GET', `/files/${uuid}/`)).toEqual(NOT_FOUND)
  expect(
    (await rest<List>('GET', '/files/', { headers: asOther })).body.total
  ).toBe(DEMO_FILES.length + 1)
})

it('answers 404 without the trailing slash', async () => {
  const response = await callRest('GET', '/files', {
    offSpec: 'a page of HTML, not an operation'
  })
  expect(response.status).toBe(404)
})

it.each([
  ['GET', '/webhooks/'],
  ['POST', '/files/remote_copy/'],
  ['GET', '/info/']
])('says it does not implement %s %s', async (method, path) => {
  const { status, body } = await rest(method, path, {
    offSpec: "the emulator's own answer"
  })
  expect(status).toBe(501)
  expect(body.detail).toContain(
    `does not implement ${method} https://api.uploadcare.com${path}`
  )
})

it('leaves the same path of any other host alone', async () => {
  expect(
    await handle(new Request('https://app.example.com/files/'))
  ).toBeUndefined()
})
