import { beforeEach, expect, it } from 'vitest'
import {
  DEMO_IMAGE_UUID,
  type EmulatorSession,
  handle,
  mintAuthToken,
  resetSession
} from '../../src/index.js'
import { rest } from '../emulator.js'

/** Two projects of one session, on the REST API and the Upload API. */
const [OWNER, OTHER] = ['demopublickey', 'secret_public_key']

let session: EmulatorSession
beforeEach(() => {
  session = resetSession()
})

const send = async (
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {}
) => {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  if (path === '/base/') body.set('file', new Blob(['x']), 'a.txt')
  const response = await handle(
    new Request(`https://upload.uploadcare.com${path}`, {
      method: 'POST',
      headers: { accept: 'application/json', ...headers },
      body
    })
  )
  return (await response?.json()) as Record<string, unknown>
}

const get = async (path: string) => {
  const response = await handle(
    new Request(`https://upload.uploadcare.com${path}`, {
      headers: { accept: 'application/json' }
    })
  )
  return (await response?.json()) as Record<string, unknown>
}

const startMultipart = async (publicKey: string) => {
  const { uuid, parts } = await send('/multipart/start/', {
    UPLOADCARE_PUB_KEY: publicKey,
    filename: 'a.bin',
    size: '10000000',
    content_type: 'application/octet-stream'
  })
  for (const part of parts as string[])
    await handle(new Request(part, { method: 'PUT', body: 'x' }))
  return String(uuid)
}
const completeMultipart = (publicKey: string, uuid: string) =>
  send('/multipart/complete/', { UPLOADCARE_PUB_KEY: publicKey, uuid })

const FROM_URL =
  'source_url=https://ucarecdn.com/a.jpg&check_URL_duplicates=1&save_URL_duplicates=1'
const fromUrl = (publicKey: string) =>
  send(`/from_url/?pub_key=${publicKey}&${FROM_URL}`, {})

const startDerivative = async (publicKey: string, source: string) => {
  const response = await handle(
    new Request('https://upload.uploadcare.com/derivative/image/edit/', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        pub_key: publicKey,
        prompt: 'a cat',
        filename: 'cat.jpg',
        source
      })
    })
  )
  return (await response?.json()) as Record<string, unknown>
}

const pollDerivative = (publicKey: string, jobId: unknown) =>
  get(`/derivative/status/?pub_key=${publicKey}&job_id=${String(jobId)}`)

/** The status of a REST call on `uuid` with the key of each project. */
const statusesOf = async (uuid: string, method = 'GET', suffix = '') => {
  const statuses: number[] = []
  for (const publicKey of [OTHER, OWNER])
    statuses.push(
      (
        await rest(method, `/files/${uuid}/${suffix}`, {
          headers: { authorization: `Uploadcare.Simple ${publicKey}:secret` }
        })
      ).status
    )
  return statuses
}

const newest = () => String([...session.files.keys()].at(-1))

it.each<[string, () => Promise<unknown>]>([
  ['/base/', () => send('/base/', { UPLOADCARE_PUB_KEY: OWNER })],
  ['/from_url/', () => fromUrl(OWNER)],
  [
    '/multipart/',
    async () => completeMultipart(OWNER, await startMultipart(OWNER))
  ],
  [
    '/derivative/',
    async () => {
      const { job_id } = await startDerivative(OWNER, DEMO_IMAGE_UUID)
      for (let polls = 0; polls < 3; polls += 1)
        await pollDerivative(OWNER, job_id)
    }
  ],
  [
    '/files/local_copy/',
    () =>
      rest('POST', '/files/local_copy/', { body: { source: DEMO_IMAGE_UUID } })
  ]
])(
  "keeps a file from %s in its project, so another's key can't delete it",
  async (_, add) => {
    const before = session.files.size
    await add()
    expect(session.files.size).toBe(before + 1)
    const uuid = newest()
    expect(await statusesOf(uuid)).toEqual([404, 200])
    expect(await statusesOf(uuid, 'DELETE', 'storage/')).toEqual([404, 200])
  }
)

it('keeps the jobs of a project from another', async () => {
  const upload = await startMultipart(OWNER)
  expect(await completeMultipart(OTHER, upload)).toMatchObject({
    error: { status_code: 404 }
  })

  await send('/base/', { UPLOADCARE_PUB_KEY: OWNER })
  expect(await startDerivative(OTHER, newest())).toMatchObject({
    error: { error_code: 'source_not_found' }
  })
  const { job_id } = await startDerivative(OWNER, DEMO_IMAGE_UUID)
  expect(await pollDerivative(OTHER, job_id)).toMatchObject({
    error: { error_code: 'job_not_found' }
  })

  await fromUrl(OWNER)
  expect(await fromUrl(OTHER)).toMatchObject({ type: 'token' })
  expect(await fromUrl(OWNER)).toMatchObject({ type: 'file_info' })
})

it('keeps a group in its project, and out of the groups of another', async () => {
  await send('/base/', { UPLOADCARE_PUB_KEY: OWNER })
  const group = async (publicKey: string, member: string) =>
    send('/group/', { pub_key: publicKey, 'files[0]': member })
  const infoOf = (publicKey: string, id: unknown) =>
    get(`/group/info/?pub_key=${publicKey}&group_id=${String(id)}`)

  const { id } = await group(OWNER, newest())
  expect(await infoOf(OWNER, id)).toMatchObject({ id, files_count: 1 })
  expect(await infoOf(OTHER, id)).toMatchObject({
    error: { error_code: 'GroupNotFoundError' }
  })
  for (const member of [newest(), String(id)])
    expect(await group(OTHER, member)).toMatchObject({
      error: { error_code: 'GroupFilesNotFoundError' }
    })
  expect(await group(OWNER, String(id))).toMatchObject({ files_count: 1 })
})

it('takes the project of a token group from its files', async () => {
  const headers = { authorization: `Bearer ${await mintAuthToken()}` }
  const group = async (...members: string[]) =>
    send(
      '/group/',
      Object.fromEntries(members.map((uuid, at) => [`files[${at}]`, uuid])),
      headers
    )
  const visibleTo = async (id: unknown) => {
    const answers = [OTHER, OWNER].map((key) =>
      get(`/group/info/?pub_key=${key}&group_id=${String(id)}`)
    )
    return (await Promise.all(answers)).map(({ error }) => error === undefined)
  }
  await send('/base/', { UPLOADCARE_PUB_KEY: OWNER })
  const mine = newest()
  await send('/base/', { UPLOADCARE_PUB_KEY: OTHER })
  const theirs = newest()

  const owned = await group(DEMO_IMAGE_UUID, mine)
  expect(await visibleTo(owned.id)).toEqual([false, true])
  expect(await visibleTo((await group(String(owned.id))).id)).toEqual([
    false,
    true
  ])
  expect(await visibleTo((await group(DEMO_IMAGE_UUID)).id)).toEqual([
    true,
    true
  ])
  for (const others of [mine, String(owned.id)])
    expect(await group(theirs, others)).toMatchObject({
      error: { error_code: 'GroupFilesNotFoundError' }
    })
})

it('shares the demo files with every project', async () => {
  expect(await statusesOf(DEMO_IMAGE_UUID)).toEqual([200, 200])
})

it('takes the project of a token upload from the key sent with it, if any', async () => {
  const headers = { authorization: `Bearer ${await mintAuthToken()}` }
  await send('/base/', { UPLOADCARE_PUB_KEY: OWNER }, headers)
  expect(await statusesOf(newest())).toEqual([404, 200])

  // The token alone names no project, so every project has the file.
  await send('/base/', {}, headers)
  expect(await statusesOf(newest())).toEqual([200, 200])
  await send('/base/', { UPLOADCARE_PUB_KEY: 'no_such_key' }, headers)
  expect(await statusesOf(newest())).toEqual([200, 200])
})
