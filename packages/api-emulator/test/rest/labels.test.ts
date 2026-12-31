import { beforeEach, describe, expect, it } from 'vitest'
import { resetSession } from '../../src/index.js'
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

  it.each(['/from_url/', '/multipart/start/'])(
    'is skipped by %s, a duplicate URL included',
    async (endpoint) => {
      const fields = new URLSearchParams({
        pub_key: 'demopublickey',
        UPLOADCARE_PUB_KEY: 'demopublickey',
        source_url: 'https://ucarecdn.com/a.jpg',
        check_URL_duplicates: '1',
        save_URL_duplicates: '1',
        filename: 'a.bin',
        size: '10000000',
        content_type: 'image/jpeg',
        'metadata[empty]': ''
      })
      const body = new FormData()
      for (const [name, value] of fields) body.set(name, value)
      for (let times = 0; times < 2; times += 1) {
        const response = await call(
          `https://upload.uploadcare.com${endpoint}?${fields}`,
          { method: 'POST', body }
        )
        expect([response.status, response.headers.get('warning')]).toEqual([
          200,
          warningOf(['`empty` has been skipped due to empty value'])
        ])
      }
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

  it('keeps the last value of a key that is there twice', async () => {
    const body = new FormData()
    body.set('UPLOADCARE_PUB_KEY', 'demopublickey')
    body.set('file', new Blob(['x']), 'a')
    for (const value of ['one', 'two']) body.append('metadata[key]', value)
    const response = await call('https://upload.uploadcare.com/base/', {
      method: 'POST',
      body
    })
    const { file } = (await response.json()) as { file: string }
    expect(response.headers.get('warning')).toBe(
      "199 Miscellaneous warning: Some values of file's metadata key `key` have been skipped due to key duplicates"
    )
    expect((await rest('GET', `/files/${file}/metadata/key/`)).body).toBe('two')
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
