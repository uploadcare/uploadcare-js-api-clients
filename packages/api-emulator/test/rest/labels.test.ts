import { beforeEach, expect, it } from 'vitest'
import { resetSession } from '../../src/index.js'
import { rest, upload } from '../emulator.js'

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
  expect((await rest('GET', `${path}/metadata/`)).body).toEqual({})
})

it.each(['', 'x'.repeat(513), 5, null])(
  'refuses %j as a metadata value',
  async (body) => {
    expect((await rest('PUT', `${path}/metadata/key/`, { body })).status).toBe(
      400
    )
  }
)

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

it.each([
  ['PUT', { tags: 'cat' }],
  ['PUT', {}],
  ['PUT', { tags: ['two words'] }],
  ['PUT', { tags: ['x'.repeat(101)] }],
  ['PATCH', { add: Array.from({ length: 49 }, (_, index) => `t${index}`) }]
])('refuses bad tags (%#) and changes nothing', async (method, body) => {
  expect((await rest(method, `${path}/tags/`, { body })).status).toBe(400)
  expect((await rest('GET', `${path}/tags/`)).body).toEqual({
    tags: ['cat', 'old']
  })
})
