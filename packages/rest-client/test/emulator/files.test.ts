import { afterAll, beforeEach, expect, it } from 'vitest'
import type { EmulatorSession } from '@uploadcare/api-emulator'
import { uploadFile } from '@uploadcare/upload-client'
import {
  copyFileToLocalStorage,
  deleteFile,
  deleteFiles,
  deleteMetadata,
  fileInfo,
  getMetadata,
  getMetadataValue,
  getTags,
  listOfFiles,
  listOfWebhooks,
  paginate,
  replaceTags,
  searchFiles,
  storeFile,
  storeFiles,
  updateMetadata,
  updateTags,
  UploadcareAuthSchema,
  UploadcareSimpleAuthSchema
} from '../../src/index'
// The Chromium project turns this into `./setup.browser`, and `src` above into
// the built bundle.
import { CONTENT, setupEmulator } from './setup.node'

/**
 * The client as an app uses it, on its default `apiBaseURL`, against
 * `@uploadcare/api-emulator`. The tests next to the sources run against the
 * real REST API instead.
 */
const emulator = setupEmulator()
let session: EmulatorSession

const keys = { publicKey: 'demopublickey', secretKey: 'secret' }
const settings = { authSchema: new UploadcareAuthSchema(keys) }

beforeEach(async () => {
  session = await emulator.reset()
})
afterAll(() => emulator.stop())

const upload = async (
  options: Omit<Parameters<typeof uploadFile>[1], 'publicKey'> = {}
) => {
  const file = await uploadFile(CONTENT, {
    publicKey: keys.publicKey,
    fileName: 'report.txt',
    contentType: 'text/plain',
    ...options
  })
  return file.uuid
}

it('reads an uploaded file, with either auth scheme', async () => {
  const uuid = await upload({ metadata: { userId: '1' }, tags: ['cat'] })

  const signed = await fileInfo({ uuid, include: 'appdata' }, settings)
  expect(signed).toMatchObject({
    uuid,
    originalFilename: 'report.txt',
    size: 7,
    isImage: false,
    datetimeRemoved: null,
    metadata: { userId: '1' },
    tags: ['cat'],
    appdata: {}
  })
  const simple = await fileInfo(
    { uuid, include: 'appdata' },
    { authSchema: new UploadcareSimpleAuthSchema(keys) }
  )
  expect(simple).toEqual(signed)
})

it('lists every file once, page by page', async () => {
  for (let index = 0; index < 3; index += 1) await upload()

  const uuids: string[] = []
  for await (const page of paginate(listOfFiles)({ limit: 2 }, settings))
    uuids.push(...page.results.map(({ uuid }) => uuid))

  expect(uuids).toEqual([...session.files.keys()])
})

it('searches, page by page', async () => {
  const uuids = [
    await upload({ tags: ['cat'] }),
    await upload({ tags: ['cat'] }),
    await upload({ tags: ['cat'] })
  ]
  await upload({ tags: ['dog'] })

  const found: string[] = []
  const pages = paginate(searchFiles)(
    {
      phrase: { originalFilename: 'report' },
      tags: { any: ['cat'] },
      size: { gt: 0 },
      sort: [{ field: 'datetimeUploaded', order: 'desc' }],
      limit: 2
    },
    settings
  )
  for await (const page of pages) {
    expect(page.results[0].highlight).toEqual({
      originalFilename: ['<em>report</em>.txt']
    })
    found.push(...page.results.map(({ uuid }) => uuid))
  }
  expect(found).toEqual(uuids.reverse())
})

it('names the field of a search that is refused', async () => {
  await expect(searchFiles({ query: 'abc' }, settings)).rejects.toMatchObject({
    name: 'RestClientValidationError',
    status: 400,
    errors: { query: ['Must be at least 4 characters.'] }
  })
})

it('stores, deletes and copies', async () => {
  const uuid = await upload({ store: false })
  expect((await storeFile({ uuid }, settings)).datetimeStored).toBeTruthy()

  const copy = await copyFileToLocalStorage(
    { source: uuid, store: true, metadata: { from: uuid } },
    settings
  )
  expect(await fileInfo({ uuid: copy.result.uuid }, settings)).toMatchObject({
    size: 7,
    metadata: { from: uuid }
  })

  expect((await deleteFile({ uuid }, settings)).datetimeRemoved).toBeTruthy()

  const uuids = [copy.result.uuid, 'nope']
  for (const batch of [storeFiles, deleteFiles])
    expect(await batch({ uuids }, settings)).toMatchObject({
      status: 'ok',
      problems: { nope: 'Invalid' },
      result: [{ uuid: copy.result.uuid }]
    })
})

it('sets and deletes metadata', async () => {
  const uuid = await upload()
  const key = 'snake_key'
  expect(await updateMetadata({ uuid, key, value: 'value' }, settings)).toBe(
    'value'
  )
  expect(await getMetadataValue({ uuid, key }, settings)).toBe('value')
  expect(await getMetadata({ uuid }, settings)).toEqual({ [key]: 'value' })
  await deleteMetadata({ uuid, key }, settings)
  expect(await getMetadata({ uuid }, settings)).toEqual({})
})

it('replaces and updates tags', async () => {
  const uuid = await upload({ tags: ['old'] })
  expect(await replaceTags({ uuid, tags: ['Cat'] }, settings)).toEqual({
    tags: ['cat'],
    added: ['cat'],
    deleted: ['old']
  })
  await updateTags({ uuid, add: ['dog'], delete: ['cat'] }, settings)
  expect(await getTags({ uuid }, settings)).toEqual({ tags: ['dog'] })
})

it('fails with the reason: a wrong key, or an endpoint the emulator lacks', async () => {
  await expect(
    listOfFiles(
      {},
      { authSchema: new UploadcareAuthSchema({ ...keys, publicKey: 'nope' }) }
    )
  ).rejects.toThrow('Public key nope not found.')
  await expect(listOfWebhooks({}, settings)).rejects.toThrow(
    'does not implement GET https://api.uploadcare.com/webhooks/'
  )
})
