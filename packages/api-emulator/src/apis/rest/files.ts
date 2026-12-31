import { isRecord, jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import {
  fileOf,
  isVisibleTo,
  type Session,
  store,
  type StoredFile,
  timestamp,
  UUID
} from '../../state/store.js'
import {
  linkTo,
  microsecondsOf,
  notFound,
  rest,
  type RestContext,
  restError,
  restFile,
  restJson
} from './respond.js'

/** A deleted file keeps its record, so it is still found here. */
const recordOf = (session: Session, uuid: string, publicKey: string) => {
  const removed = session.removed.get(uuid)
  return removed && isVisibleTo(removed, publicKey)
    ? removed
    : fileOf(session, uuid, publicKey)
}

/** Storing a deleted file brings it back. */
const storeFile = (session: Session, file: StoredFile) => {
  if (file.datetimeRemoved) {
    session.removed.delete(file.uuid)
    session.files.set(file.uuid, file)
    file.datetimeRemoved = null
  }
  file.isStored = true
  file.datetimeStored = timestamp(session)
}

const deleteFile = (session: Session, file: StoredFile) => {
  if (file.datetimeRemoved) return
  session.files.delete(file.uuid)
  session.removed.set(file.uuid, file)
  file.datetimeRemoved = timestamp(session)
}

type Change = typeof storeFile

const changeOne = (change: Change) =>
  rest(({ request, params, session, publicKey }) => {
    const file = recordOf(session, params.uuid ?? '', publicKey)
    if (!file) return notFound()
    change(session, file)
    return restJson(restFile(request, file))
  })

const changeMany = (change: Change) =>
  rest(async ({ request, session, publicKey }) => {
    const uuids: unknown = await request.json().catch(() => undefined)
    if (!Array.isArray(uuids)) return restError(400, 'Expected list of UUIDs')
    if (uuids.length === 0)
      return restError(400, 'List of UUIDs can not be empty')
    if (uuids.length > 100)
      return restError(
        400,
        'Maximum UUIDs per request is exceeded. The limit is 100'
      )
    const problems: Record<string, string> = {}
    const result = uuids.map(String).flatMap((uuid) => {
      const file = recordOf(session, uuid, publicKey)
      if (!file) {
        problems[uuid] = UUID.test(uuid) ? 'Missing in the project' : 'Invalid'
        return []
      }
      change(session, file)
      return [restFile(request, file)]
    })
    return restJson({ status: 'ok', problems, result })
  })

const listFiles = ({ request, session, publicKey }: RestContext) => {
  const query = new URL(request.url).searchParams
  const limit = Number(query.get('limit') ?? 100)
  const descending = query.get('ordering') === '-datetime_uploaded'
  const from = query.get('from')
  const to = query.get('to')
  const stored = query.get('stored')
  for (const bound of [from, to])
    if (bound !== null && Number.isNaN(microsecondsOf(bound)))
      return restError(400, 'Invalid date format.')

  const mine = (files: Map<string, StoredFile>) =>
    [...files.values()].filter((file) => isVisibleTo(file, publicKey))
  const present = mine(session.files)
  const removed = mine(session.removed)

  const queried = (query.get('removed') === 'true' ? removed : present)
    .filter((file) => stored === null || String(file.isStored) === stored)
    .toSorted(
      (a, b) =>
        (microsecondsOf(a.datetimeUploaded) -
          microsecondsOf(b.datetimeUploaded)) *
        (descending ? -1 : 1)
    )

  /** Whether `file` is at `bound` or after it, in the order asked for. */
  const reaches = (file: StoredFile, bound: string) => {
    const distance =
      microsecondsOf(file.datetimeUploaded) - microsecondsOf(bound)
    return descending ? distance <= 0 : distance >= 0
  }
  // A page starts at `from`, or ends at `to`: how `next` and `previous` point
  // at their page. Both count the file at the bound in.
  let start = 0
  if (from !== null) {
    const first = queried.findIndex((file) => reaches(file, from))
    start = first === -1 ? queried.length : first
  } else if (to !== null) {
    const last = queried.findIndex((file) => reaches(file, to))
    start = Math.max(0, (last === -1 ? queried.length : last + 1) - limit)
  }
  const page = queried.slice(start, start + limit)
  const following = queried[start + limit]
  const preceding = queried[start - 1]

  return restJson({
    next: following
      ? linkTo(request, {
          limit,
          from: following.datetimeUploaded,
          to: undefined,
          offset: 0
        })
      : null,
    previous: preceding
      ? linkTo(request, {
          limit,
          from: undefined,
          to: preceding.datetimeUploaded,
          offset: 0
        })
      : null,
    total: queried.length,
    totals: {
      removed: removed.length,
      stored: present.filter((file) => file.isStored).length,
      unstored: present.filter((file) => !file.isStored).length
    },
    per_page: limit,
    results: page.map((file) => restFile(request, file))
  })
}

/** The file's uuid in a CDN URL or on its own. Operations are ignored. */
const SOURCE = /^(?:https?:\/\/[^/]+\/)?([0-9a-f-]{36})(?:\/|$)/i

const copyFile = async ({ request, session, publicKey }: RestContext) => {
  const body = await jsonRecord(request)
  const source = typeof body?.source === 'string' ? body.source : ''
  const uuid = SOURCE.exec(source)?.[1]
  const original = uuid && fileOf(session, uuid, publicKey)
  if (!original) return restError(400, 'Bad `source` parameter.')
  const copy = store(session, {
    name: original.name,
    mimeType: original.mimeType,
    bytes: original.bytes,
    publicKey: original.publicKey,
    isStored: String(body?.store) === 'true',
    metadata: isRecord(body?.metadata)
      ? Object.fromEntries(
          Object.entries(body.metadata).map(([key, value]) => [
            key,
            String(value)
          ])
        )
      : {}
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
    201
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
    rest(({ request, params, session, publicKey }) => {
      const file = recordOf(session, params.uuid ?? '', publicKey)
      return file ? restJson(restFile(request, file)) : notFound()
    })
  ),
  route('PUT', '/files/:uuid/storage/', changeOne(storeFile)),
  route('DELETE', '/files/:uuid/storage/', changeOne(deleteFile))
]
