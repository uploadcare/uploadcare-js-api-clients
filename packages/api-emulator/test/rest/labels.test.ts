import { beforeEach, expect, it } from 'vitest'
import { resetSession } from '../../src/index.js'
import { call, rest, upload, uploadFile } from '../emulator.js'

let path: string
beforeEach(async () => {
  resetSession()
  path = `/files/${await upload({ fields: { tags: 'cat,old' } })}`
})

it('sets, reads and deletes metadata', async () => {
  const key = `${path}/metadata/my:key.1/`
  expect(await rest('PUT', key, { body: 'one' })).toEqual({
    status: 200,
    body: 'one'
  })
  await rest('PUT', key, { body: 'two' })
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
    await rest('PUT', `${path}/metadata/${key}/`, { body: 'one' })

  expect(
    (await rest('PUT', `${path}/metadata/k50/`, { body: 'one' })).status
  ).toBe(400)
  expect(
    (await rest('PUT', `${path}/metadata/k0/`, { body: 'two' })).status
  ).toBe(200)
  expect(
    Object.keys((await rest('GET', `${path}/metadata/`)).body)
  ).toHaveLength(50)
})

it('takes 50 metadata keys with an upload or a copy, and refuses 51', async () => {
  const source = await upload()
  const statuses = async (count: number) => {
    const keys = Array.from({ length: count }, (_, index) => `k${index}`)
    const metadata = Object.fromEntries(keys.map((key) => [key, 'one']))
    const fields = Object.fromEntries(
      keys.map((key) => [`metadata[${key}]`, 'one'])
    )
    const body = { source, metadata }
    return [
      (await uploadFile({ fields })).status,
      (await rest('POST', '/files/local_copy/', { body })).status
    ]
  }
  expect(await statuses(50)).toEqual([200, 201])
  expect(await statuses(51)).toEqual([400, 400])
})

it('refuses 51 metadata keys for a URL that was uploaded before, too', async () => {
  const session = resetSession()
  const query = new URLSearchParams({
    pub_key: 'demopublickey',
    source_url: 'https://ucarecdn.com/a.jpg',
    check_URL_duplicates: '1',
    save_URL_duplicates: '1'
  })
  const statusOf = async () =>
    (
      await call(`https://upload.uploadcare.com/from_url/?${query}`, {
        method: 'POST'
      })
    ).status
  expect(await statusOf()).toBe(200)
  const before = session.files.size
  for (let index = 0; index < 51; index += 1)
    query.set(`metadata[k${index}]`, 'one')
  expect(await statusOf()).toBe(400)
  expect(session.files.size).toBe(before)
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
        body: { tags: [' Cute ', 'animal', 'cat', 'CAT', ''] }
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
  ).toEqual({ tags: ['cute', 'animal', 'cat'], added: [], deleted: [] })
  expect(
    (await rest('PUT', `${path}/tags/`, { body: { tags: [] } })).body.tags
  ).toEqual([])
})

it('adds and deletes tags in one request, deleting first', async () => {
  expect(
    (
      await rest('PATCH', `${path}/tags/`, {
        body: { add: ['dog', 'cat'], delete: ['old', 'nope'] }
      })
    ).body
  ).toEqual({ tags: ['cat', 'dog'], added: ['dog'], deleted: ['old'] })
  expect((await rest('PATCH', `${path}/tags/`, { body: {} })).body).toEqual({
    tags: ['cat', 'dog'],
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
