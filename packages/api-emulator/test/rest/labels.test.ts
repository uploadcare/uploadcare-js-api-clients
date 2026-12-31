import { beforeEach, describe, expect, it } from 'vitest'
import { resetSession } from '../../src/index.js'
import { sessionOf } from '../../src/state/store.js'
import { call, callRest, rest, upload, uploadFile } from '../emulator.js'

/** `offSpec` for the first value of a key. */
const CREATED = 'the API answers 201, which the spec leaves out'

let path: string
beforeEach(async () => {
  resetSession()
  path = `/files/${await upload({ fields: { tags: 'cat,old' } })}`
})

it('sets, reads and deletes metadata', async () => {
  const key = `${path}/metadata/my:key.1/`
  expect(await rest('PUT', key, { body: 'one', offSpec: CREATED })).toEqual({
    status: 201,
    body: 'one'
  })
  expect((await rest('PUT', key, { body: 'two' })).status).toBe(200)
  expect((await rest('GET', key)).body).toBe('two')
  expect((await rest('GET', `${path}/metadata/`)).body).toEqual({
    'my:key.1': 'two'
  })
  expect((await rest('DELETE', key)).status).toBe(204)
  // Again: there is nothing to delete, and that is fine.
  expect((await rest('DELETE', key)).status).toBe(204)
  expect((await rest('GET', `${path}/metadata/`)).body).toEqual({})
})

it('keeps at most 50 metadata keys, and still replaces one of them', async () => {
  const keys = Array.from({ length: 50 }, (_, index) => `k${index}`)
  for (const key of keys)
    await rest('PUT', `${path}/metadata/${key}/`, {
      body: 'one',
      offSpec: CREATED
    })

  expect(await rest('PUT', `${path}/metadata/k50/`, { body: 'one' })).toEqual({
    status: 400,
    body: {
      detail:
        'Number of metadata keys per file has been exceeded. The limit is 50.'
    }
  })
  expect(
    (await rest('PUT', `${path}/metadata/k0/`, { body: 'two' })).status
  ).toBe(200)
  expect(
    Object.keys((await rest('GET', `${path}/metadata/`)).body)
  ).toHaveLength(50)
})

const FROM_URL = {
  pub_key: 'demopublickey',
  source_url: 'https://ucarecdn.com/a.jpg',
  check_URL_duplicates: '1',
  save_URL_duplicates: '1'
}
const fromUrl = async ({
  query = new URLSearchParams(),
  body
}: {
  query?: URLSearchParams
  body?: URLSearchParams
}) =>
  call(`https://upload.uploadcare.com/from_url/?${query}`, {
    method: 'POST',
    body: body ?? null
  })

const startMultipart = async (fields: [string, string][]) => {
  const body = new FormData()
  for (const [name, value] of [
    ['UPLOADCARE_PUB_KEY', 'demopublickey'],
    ['filename', 'a.bin'],
    ['size', '10000000'],
    ['content_type', 'image/jpeg'],
    ...fields
  ] as const)
    body.append(name, value)
  return call('https://upload.uploadcare.com/multipart/start/', {
    method: 'POST',
    body
  })
}

const warningOf = (warnings: string[]) =>
  `199 Miscellaneous warning: ${warnings.map((each) => `File's metadata key ${each}`).join('; ')}`

describe('metadata of an upload or a copy that can not be kept', () => {
  const keys = Array.from({ length: 51 }, (_, index) => `k${index}`)
  const given: [string, string][] = [
    ['two words', 'one'],
    ['x'.repeat(65), 'one'],
    ['empty', ''],
    ['long', 'x'.repeat(513)],
    ...keys.map((key): [string, string] => [key, 'one'])
  ]
  const kept = Object.fromEntries(keys.slice(0, 50).map((key) => [key, 'one']))
  const WARNINGS = [
    '`two words` has been skipped due to its invalid format',
    `\`${'x'.repeat(65)}\` has been skipped due to length limit`,
    '`empty` has been skipped due to empty value',
    '`long` has been skipped due to length limit of value',
    '`k50` has been skipped due to limit of keys number'
  ]

  it('is skipped by an upload, with a warning', async () => {
    const response = await uploadFile({
      fields: Object.fromEntries(
        given.map(([key, value]) => [`metadata[${key}]`, value])
      )
    })
    const { file } = (await response.json()) as { file: string }
    expect(response.headers.get('warning')).toBe(warningOf(WARNINGS))
    expect((await rest('GET', `/files/${file}/metadata/`)).body).toEqual(kept)
  })

  it('is skipped by /multipart/start/, with a warning', async () => {
    const response = await startMultipart([['metadata[empty]', '']])
    expect(response.headers.get('warning')).toBe(
      warningOf(['`empty` has been skipped due to empty value'])
    )
  })

  it.each(['query', 'body'])(
    'is skipped by /from_url/, a duplicate URL included, when it is in the %s',
    async (place) => {
      const fields = new URLSearchParams({
        ...FROM_URL,
        'metadata[empty]': ''
      })
      const types: unknown[] = []
      for (let times = 0; times < 2; times += 1) {
        const response = await fromUrl(
          place === 'query' ? { query: fields } : { body: fields }
        )
        expect(response.headers.get('warning')).toBe(
          warningOf(['`empty` has been skipped due to empty value'])
        )
        types.push(((await response.json()) as { type: string }).type)
      }
      expect(types).toEqual(['token', 'file_info'])
    }
  )

  it('is skipped by a copy, with a warning', async () => {
    const response = await callRest('POST', '/files/local_copy/', {
      body: {
        source: await upload(),
        metadata: { number: 5, ...Object.fromEntries(given) }
      }
    })
    const { result } = (await response.json()) as { result: { uuid: string } }
    expect(response.headers.get('warning')).toBe(
      warningOf([
        '`number` has been skipped due to invalid value type',
        ...WARNINGS
      ])
    )
    expect((await rest('GET', `/files/${result.uuid}/metadata/`)).body).toEqual(
      kept
    )
  })

  const TWICE: [string, string][] = [
    ['metadata[key]', 'one'],
    ['metadata[key]', 'two']
  ]
  const DUPLICATE =
    "199 Miscellaneous warning: Some values of file's metadata key `key` have been skipped due to key duplicates"

  it('keeps the last value of a key that is there twice', async () => {
    const body = new FormData()
    body.set('UPLOADCARE_PUB_KEY', 'demopublickey')
    body.set('file', new Blob(['x']), 'a')
    for (const [name, value] of TWICE) body.append(name, value)
    const response = await call('https://upload.uploadcare.com/base/', {
      method: 'POST',
      body
    })
    const { file } = (await response.json()) as { file: string }
    expect(response.headers.get('warning')).toBe(DUPLICATE)
    expect((await rest('GET', `/files/${file}/metadata/key/`)).body).toBe('two')
  })

  it('keeps the last value in /multipart/start/ and /from_url/, too', async () => {
    const session = resetSession()
    const { multipart } = sessionOf(new Request('https://x.test'))
    const start = await startMultipart(TWICE)
    const { uuid } = (await start.json()) as { uuid: string }
    expect(start.headers.get('warning')).toBe(DUPLICATE)
    expect(multipart.get(uuid)?.metadata).toEqual({ key: 'two' })

    const query = new URLSearchParams(FROM_URL)
    const body = new URLSearchParams(TWICE)
    const answer = await fromUrl({ query, body })
    expect(answer.headers.get('warning')).toBe(DUPLICATE)
    expect([...session.files.values()].at(-1)?.metadata).toEqual({ key: 'two' })
  })
})

const startWithJson = (tags: string) =>
  call('https://upload.uploadcare.com/multipart/start/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      UPLOADCARE_PUB_KEY: 'demopublickey',
      filename: 'a.bin',
      size: '10000000',
      content_type: 'image/jpeg',
      'metadata[hello]': 'yes',
      tags
    })
  })

it('keeps the labels of a JSON /multipart/start/, too', async () => {
  resetSession()
  const { multipart } = sessionOf(new Request('https://x.test'))
  const { uuid } = (await (await startWithJson('cat')).json()) as {
    uuid: string
  }
  expect(multipart.get(uuid)).toMatchObject({
    metadata: { hello: 'yes' },
    tags: ['cat']
  })
  expect((await startWithJson('cat,,dog')).status).toBe(400)
})

const labels = (value: string) => ({
  [`metadata[${value}]`]: 'x',
  tags: value
})

describe('where /from_url/ finds metadata and tags', () => {
  const stored = async (request: Parameters<typeof fromUrl>[0]) => {
    const session = resetSession()
    expect((await fromUrl(request)).status).toBe(200)
    const file = [...session.files.values()].at(-1)
    return [file?.metadata, file?.tags]
  }

  it('is the query of a request without a body', async () => {
    const query = new URLSearchParams({ ...FROM_URL, ...labels('query') })
    expect(await stored({ query })).toEqual([{ query: 'x' }, ['query']])
  })

  it('is the body alone when it has any field', async () => {
    const query = new URLSearchParams({ ...FROM_URL, ...labels('query') })
    expect(
      await stored({ query, body: new URLSearchParams(labels('body')) })
    ).toEqual([{ body: 'x' }, ['body']])
    expect(
      await stored({ query, body: new URLSearchParams({ store: '1' }) })
    ).toEqual([{}, []])
  })
})

it('keeps a key that JavaScript objects have a meaning for', async () => {
  const uuid = await upload({ fields: { 'metadata[__proto__]': 'one' } })
  expect(await rest('GET', `/files/${uuid}/metadata/__proto__/`)).toEqual({
    status: 200,
    body: 'one'
  })
})

it('replaces tags, normalized, and reports what changed', async () => {
  expect(
    (
      await rest('PUT', `${path}/tags/`, {
        body: { tags: [' Cute ', 'animal', 'cat', 'CAT'] }
      })
    ).body
  ).toEqual({
    tags: ['cute', 'animal', 'cat'],
    added: ['animal', 'cute'],
    deleted: ['old']
  })
  expect(
    (
      await rest('PUT', `${path}/tags/`, {
        body: { tags: ['cat', 'animal', 'cute'] }
      })
    ).body
  ).toEqual({ tags: ['cat', 'animal', 'cute'], added: [], deleted: [] })
  expect(
    (await rest('PUT', `${path}/tags/`, { body: { tags: [] } })).body.tags
  ).toEqual([])
})

it('adds and deletes tags in one request, deleting first', async () => {
  expect(
    (
      await rest('PATCH', `${path}/tags/`, {
        body: { add: ['dog', 'cat', 'ant'], delete: ['old', 'nope'] }
      })
    ).body
  ).toEqual({
    tags: ['cat', 'dog', 'ant'],
    added: ['dog', 'ant'],
    deleted: ['old']
  })
  expect((await rest('PATCH', `${path}/tags/`, { body: {} })).body).toEqual({
    tags: ['cat', 'dog', 'ant'],
    added: [],
    deleted: []
  })
})

it('changes nothing when it refuses tags', async () => {
  const add = Array.from({ length: 49 }, (_, index) => `t${index}`)
  const { status } = await rest('PATCH', `${path}/tags/`, { body: { add } })
  expect(status).toBe(400)
  expect((await rest('GET', `${path}/tags/`)).body).toEqual({
    tags: ['cat', 'old']
  })
})
