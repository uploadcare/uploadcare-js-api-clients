import { isRecord, jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import { keepMetadata, warningHeader } from '../../state/metadata.js'
import {
  fileOf,
  isVisibleTo,
  type Session,
  store,
  type FileRecord,
  timestamp,
  UUID
} from '../../state/store.js'
import {
  linkTo,
  microsecondsOf,
  notFound,
  recordOf,
  rest,
  type RestContext,
  restError,
  restFile,
  restJson,
  withFile
} from './respond.js'

/** Storing a deleted file brings it back. */
const storeFile = (session: Session, file: FileRecord) => {
  if (file.isStored) return
  session.removed.delete(file.uuid)
  session.files.set(file.uuid, file)
  file.datetimeRemoved = null
  file.isStored = true
  file.datetimeStored = timestamp(session)
}

const deleteFile = (session: Session, file: FileRecord) => {
  if (file.datetimeRemoved) return
  session.files.delete(file.uuid)
  session.removed.set(file.uuid, file)
  file.datetimeRemoved = timestamp(session)
  file.isStored = false
  file.datetimeStored = null
}

type Change = typeof storeFile

const changeOne = (change: Change) =>
  withFile((file, { request, session }) => {
    change(session, file)
    return restJson(restFile(request, file))
  })

const changeMany = (change: Change) =>
  rest(async ({ request, session, publicKey }) => {
    const body: unknown = await request.json().catch(() => undefined)
    if (!Array.isArray(body)) return restError(400, 'Expected list of UUIDs.')
    if (body.length === 0)
      return restError(400, 'List of UUIDs can not be empty.')
    const uuids = [...new Set(body.map(String))]
    if (uuids.length > 100)
      return restError(
        400,
        'Maximum UUIDs per request is exceeded. The limit is 100.'
      )
    const problems: [string, string][] = []
    const result = uuids.flatMap((uuid) => {
      const file = recordOf(session, uuid, publicKey)
      if (!file) {
        problems.push([
          uuid,
          UUID.test(uuid) ? 'Missing in the project' : 'Invalid'
        ])
        return []
      }
      change(session, file)
      return [restFile(request, file)]
    })
    return restJson({
      status: 'ok',
      problems: Object.fromEntries(problems),
      result
    })
  })

/** A limit that makes no sense is ignored, not refused. */
const limitOf = (value: string | null) =>
  value && /^\d+$/.test(value) && Number(value) > 0
    ? Math.min(Number(value), 1000)
    : 100

/**
 * A filter of the list: `undefined` for files of both kinds, a string for the
 * reason to refuse it.
 */
const filterOf = (query: URLSearchParams, name: string, fallback: string) => {
  const value = (query.get(name) ?? fallback).toLowerCase()
  if (value === '' || value === 'all') return undefined
  if (value === '1' || value === 'true') return true
  if (value === '0' || value === 'false') return false
  return `"${name}" parameter should be "true" or "false".`
}

const listFiles = ({ request, session, publicKey }: RestContext) => {
  const query = new URL(request.url).searchParams
  const limit = limitOf(query.get('limit'))
  const ordering = query.get('ordering') ?? 'datetime_uploaded'
  const descending = ordering.startsWith('-')
  if (!/^-?datetime_uploaded$/.test(ordering))
    return restError(400, `ordering \`${ordering}\` is not supported`)
  const isRemoved = filterOf(query, 'removed', 'false')
  if (typeof isRemoved === 'string') return restError(400, isRemoved)
  const isStored = filterOf(query, 'stored', '')
  if (typeof isStored === 'string') return restError(400, isStored)
  // With both, `to` counts, and nobody looks at `from`.
  const to = query.get('to')
  const from = to === null ? query.get('from') : null
  const bound = to ?? from
  if (bound !== null && Number.isNaN(microsecondsOf(bound)))
    return restError(400, `'${bound}' is not valid iso8601 datetime.`)

  const mine = (files: Map<string, FileRecord>) =>
    [...files.values()].filter((file) => isVisibleTo(file, publicKey))
  // A deleted file isn't stored, so nothing is both.
  const present = isRemoved === true ? [] : mine(session.files)
  const removed = isRemoved === false ? [] : mine(session.removed)
  const queried = [...present, ...removed]
    .filter((file) => isStored === undefined || file.isStored === isStored)
    .toSorted(
      (a, b) =>
        (microsecondsOf(a.datetimeUploaded) -
          microsecondsOf(b.datetimeUploaded)) *
        (descending ? -1 : 1)
    )

  /** How far `file` comes after `position`, in the order asked for. */
  const distance = (file: FileRecord, position: string) =>
    (microsecondsOf(file.datetimeUploaded) - microsecondsOf(position)) *
    (descending ? -1 : 1)
  // A page starts after `from`, or ends before `to`: neither counts the file at
  // the bound in.
  const count = (isBefore: (file: FileRecord) => boolean) =>
    queried.filter(isBefore).length
  const end = to === null ? undefined : count((file) => distance(file, to) < 0)
  const start =
    end === undefined
      ? from === null
        ? 0
        : count((file) => distance(file, from) <= 0)
      : Math.max(0, end - limit)
  const page = queried.slice(start, end ?? start + limit)

  return restJson({
    next:
      start + page.length < queried.length
        ? linkTo(request, {
            limit,
            from: page.at(-1)?.datetimeUploaded,
            to: undefined,
            offset: 0
          })
        : null,
    previous:
      start > 0
        ? linkTo(request, {
            limit,
            from: undefined,
            to: page[0]?.datetimeUploaded ?? from ?? undefined,
            offset: 0
          })
        : null,
    total: queried.length,
    // Of the kinds of files the filters leave in, not of the whole project.
    totals: {
      removed: isStored === true ? 0 : removed.length,
      stored:
        isStored === false ? 0 : present.filter((file) => file.isStored).length,
      unstored:
        isStored === true ? 0 : present.filter((file) => !file.isStored).length
    },
    per_page: limit,
    results: page.map((file) => restFile(request, file))
  })
}

/** The file's uuid in a CDN URL or on its own. Operations are ignored. */
const SOURCE = /^(?:https?:\/\/[^/]+\/)?([0-9a-f-]{36})(?:\/|$)/i

const copyFile = async ({ request, session, publicKey }: RestContext) => {
  const body = await jsonRecord(request)
  if (!body?.source) return restError(400, '"source" parameter is required.')
  const uuid = typeof body.source === 'string' && SOURCE.exec(body.source)?.[1]
  if (!uuid)
    return restError(400, 'Bad "source" parameter. Use UUID or CDN URL.')
  const original = fileOf(session, uuid, publicKey)
  if (!original) return notFound()
  const { metadata, warnings } = keepMetadata(
    Object.entries(isRecord(body.metadata) ? body.metadata : {})
  )
  const copy = store(session, {
    name: original.name,
    mimeType: original.mimeType,
    bytes: original.bytes,
    publicKey,
    isStored: String(body.store) === 'true',
    metadata
  })
  // The copy has only begun when the API answers; `GET /files/<uuid>/` has the
  // rest.
  return restJson(
    {
      type: 'file',
      result: {
        ...restFile(request, copy),
        is_image: false,
        is_ready: false,
        mime_type: 'application/octet-stream',
        size: 0,
        content_info: null
      }
    },
    201,
    warningHeader(warnings)
  )
}

export const fileRoutes: Route[] = [
  route('GET', '/files/', rest(listFiles)),
  route('PUT', '/files/storage/', changeMany(storeFile)),
  route('DELETE', '/files/storage/', changeMany(deleteFile)),
  route('POST', '/files/local_copy/', rest(copyFile)),
  route(
    'GET',
    '/files/:uuid/',
    withFile((file, { request }) => restJson(restFile(request, file)))
  ),
  route('PUT', '/files/:uuid/storage/', changeOne(storeFile)),
  route('DELETE', '/files/:uuid/storage/', changeOne(deleteFile))
]
