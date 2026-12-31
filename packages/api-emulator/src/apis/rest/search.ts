import { isRecord, jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import {
  fileOf,
  isVisibleTo,
  type Session,
  type FileRecord,
  UUID
} from '../../state/store.js'
import { normalizeTags } from '../../state/tags.js'
import {
  linkTo,
  microsecondsOf,
  rest,
  type RestContext,
  restFile,
  restJson
} from './respond.js'
import {
  type FieldErrors,
  isStrings,
  itemProblems,
  listProblem,
  typeName
} from './validate.js'

/**
 * `POST /files/search/`, by https://uploadcare.com/docs/file-search/. Full-text
 * matching is a plain substring search: every word of the text, in one field,
 * whatever the case. `fuzziness` is accepted and changes nothing.
 */

type Highlight = {
  original_filename?: string[]
  detected_mime_type?: string[]
  metadata?: Record<string, string>
}

/**
 * A condition's verdict on a file: `false`, or what it highlights (nothing, for
 * a filter).
 */
type Condition = (file: FileRecord) => Highlight | boolean

/** Thrown by the parsers below; `searchFiles` answers it as a 400. */
class InvalidSearch extends Error {
  readonly errors: { [field: string]: FieldErrors }
  constructor(errors: { [field: string]: FieldErrors }) {
    super('Invalid search')
    this.errors = errors
  }
}

const refuse = (field: string, errors: FieldErrors): never => {
  throw new InvalidSearch({ [field]: errors })
}

const nonField = (message: string) => ({ non_field_errors: [message] })

const pythonList = (items: string[]) =>
  `[${items.map((item) => `'${item}'`).join(', ')}]`

const object = (field: string, value: unknown) =>
  isRecord(value)
    ? value
    : refuse(
        field,
        nonField(
          `Invalid data. Expected a dictionary, but got ${typeName(value)}.`
        )
      )

/** `value`, if it is a list of `min` to `max` strings without a problem. */
const strings = (
  value: unknown,
  fail: (errors: FieldErrors) => never,
  {
    min = 0,
    max = Infinity,
    problemOf = () => undefined
  }: {
    min?: number
    max?: number
    problemOf?: (item: string) => string | undefined
  } = {}
): string[] => {
  if (!isStrings(value)) return fail(listProblem(value))
  const problem = itemProblems(value, problemOf)
  if (problem !== undefined) return fail(problem)
  if (value.length < min)
    return fail([`Ensure this field has at least ${min} elements.`])
  if (value.length > max)
    return fail([`Ensure this field has no more than ${max} elements.`])
  return value
}

/** `text` with every one of `words` in `<em>`, if it has them all. */
const mark = (text: string, words: string[]) => {
  const lower = text.toLowerCase()
  if (!words.every((word) => lower.includes(word))) return undefined
  let marked = ''
  for (let index = 0; index < text.length;) {
    const word = words.find((each) => lower.startsWith(each, index)) ?? ''
    const end = index + (word.length || 1)
    const part = text.slice(index, end)
    marked += word ? `<em>${part}</em>` : part
    index = end
  }
  return marked
}

const FULL_TEXT: Record<
  string,
  (file: FileRecord, words: string[]) => Highlight | undefined
> = {
  original_filename: (file, words) => {
    const marked = mark(file.name, words)
    return marked === undefined ? undefined : { original_filename: [marked] }
  },
  detected_mime_type: (file, words) => {
    const marked = mark(file.mimeType, words)
    return marked === undefined ? undefined : { detected_mime_type: [marked] }
  },
  // Keys are searched too, but only values are highlighted.
  metadata: (file, words) => {
    const matched = Object.entries(file.metadata).filter(
      ([key, value]) => mark(`${key} ${value}`, words) !== undefined
    )
    return matched.length > 0
      ? {
          metadata: Object.fromEntries(
            matched.map(([key, value]) => [key, mark(value, words) ?? value])
          )
        }
      : undefined
  }
}

/** `undefined` for a value too short to search for. */
const wordsOf = (value: unknown) =>
  typeof value === 'string' && value.trim().length >= 4
    ? value.trim().toLowerCase().split(/\s+/)
    : undefined

const TOO_SHORT = ['Must be at least 4 characters.']

/** Whether `query` is the file's uuid, which also ranks it first. */
const isUuidOf = (query: unknown, file: FileRecord) =>
  typeof query === 'string' && query.trim().toLowerCase() === file.uuid

const parseQuery = (value: unknown): Condition => {
  const words = wordsOf(value) ?? refuse('query', TOO_SHORT)
  return (file) => {
    const found = Object.values(FULL_TEXT).flatMap(
      (search) => search(file, words) ?? []
    )
    return found.length > 0
      ? Object.assign({}, ...found)
      : isUuidOf(value, file)
  }
}

const parsePhrase = (value: unknown): Condition | undefined => {
  const searches = Object.entries(object('phrase', value)).flatMap(
    ([field, text]) => {
      const search = Object.hasOwn(FULL_TEXT, field) && FULL_TEXT[field]
      if (!search) return []
      const words = wordsOf(text) ?? refuse('phrase', { [field]: TOO_SHORT })
      return [(file: FileRecord) => search(file, words)]
    }
  )
  if (searches.length === 0) return undefined
  return (file) => {
    const found = searches.map((search) => search(file))
    return found.includes(undefined) ? false : Object.assign({}, ...found)
  }
}

const exactValue = (file: FileRecord, field: string) => {
  if (field === 'uuid') return file.uuid
  if (field === 'original_filename') return file.name
  if (field === 'detected_mime_type') return file.mimeType
  const key = /^metadata\[(.+)\]$/.exec(field)?.[1]
  return key !== undefined && Object.hasOwn(file.metadata, key)
    ? file.metadata[key]
    : undefined
}

const EXACT = /^(uuid|original_filename|detected_mime_type|metadata\[.+\])$/

const parseExact = (value: unknown): Condition | undefined => {
  const wanted = Object.entries(object('exact', value))
    .filter(([field]) => EXACT.test(field))
    .map(([field, values]): [string, string[]] => [
      field,
      strings(values, (errors) => refuse('exact', { [field]: errors }), {
        min: 1,
        problemOf: (item) =>
          field === 'uuid' && !UUID.test(item)
            ? 'Must be a valid UUID.'
            : undefined
      })
    ])
  if (wanted.length === 0) return undefined
  return (file) =>
    wanted.every(([field, values]) => {
      const actual = exactValue(file, field)
      return actual !== undefined && values.includes(actual)
    })
}

const COMPARE: Record<string, (distance: number) => boolean> = {
  gt: (distance) => distance > 0,
  gte: (distance) => distance >= 0,
  lt: (distance) => distance < 0,
  lte: (distance) => distance <= 0
}

const parseRange = (
  field: string,
  value: unknown,
  toNumber: (bound: unknown) => number,
  problem: string,
  actual: (file: FileRecord) => number
): Condition => {
  const bounds = Object.entries(object(field, value)).flatMap(
    ([operator, bound]) => {
      const compare = Object.hasOwn(COMPARE, operator) && COMPARE[operator]
      if (!compare) return []
      const limit = toNumber(bound)
      return Number.isNaN(limit)
        ? refuse(field, { [operator]: [problem] })
        : [(file: FileRecord) => compare(actual(file) - limit)]
    }
  )
  if (bounds.length === 0)
    refuse(field, nonField('At least one operator is required.'))
  return (file) => bounds.every((isWithin) => isWithin(file))
}

const parseTags = (value: unknown): Condition => {
  const given = object('tags', value)
  const list = (name: string) =>
    normalizeTags(
      strings(
        given[name] ?? [],
        (errors) => refuse('tags', { [name]: errors }),
        {
          max: 50,
          problemOf: (tag) =>
            tag.trim() ? undefined : 'This field may not be blank.'
        }
      )
    )
  const [any, all, none] = [list('any'), list('all'), list('none')]
  if (any.length + all.length + none.length === 0)
    refuse(
      'tags',
      nonField('At least one of "any", "all", "none" must be non-empty.')
    )
  return ({ tags }) =>
    (any.length === 0 || any.some((tag) => tags.includes(tag))) &&
    all.every((tag) => tags.includes(tag)) &&
    !none.some((tag) => tags.includes(tag))
}

const CONDITIONS: Record<string, (value: unknown) => Condition | undefined> = {
  query: parseQuery,
  phrase: parsePhrase,
  exact: parseExact,
  datetime_uploaded: (value) =>
    parseRange(
      'datetime_uploaded',
      value,
      (bound) => (typeof bound === 'string' ? microsecondsOf(bound) : NaN),
      'Datetime has wrong format. Use one of these formats instead: YYYY-MM-DDThh:mm[:ss[.uuuuuu]][+HH:MM|-HH:MM|Z].',
      (file) => microsecondsOf(file.datetimeUploaded)
    ),
  size: (value) =>
    parseRange(
      'size',
      value,
      (bound) => (Number.isInteger(bound) ? Number(bound) : NaN),
      'A valid integer is required.',
      (file) => file.size
    ),
  is_image: (value) =>
    typeof value === 'boolean'
      ? (file) => Boolean(file.image) === value
      : refuse('is_image', 'Must be a boolean value.'),
  tags: parseTags
}

type Order = (a: FileRecord, b: FileRecord) => number

const byText = (a: string, b: string) => Number(a > b) - Number(a < b)

/** Every match scores the same but the file whose uuid `query` is. */
const orders = (query: unknown): Record<string, Order> => ({
  score: (a, b) => Number(isUuidOf(query, a)) - Number(isUuidOf(query, b)),
  datetime_uploaded: (a, b) => byText(a.datetimeUploaded, b.datetimeUploaded),
  size: (a, b) => a.size - b.size,
  original_filename: (a, b) => byText(a.name, b.name)
})

const parseSort = (body: Record<string, unknown>) => {
  const sort = strings(
    body.sort ?? ['-score'],
    (errors) => refuse('sort', errors),
    { min: 1, max: 4 }
  )
  const byKey = orders(body.query)
  const keys = sort.map((key, index) => {
    const name = key.replace(/^-/, '')
    const order = Object.hasOwn(byKey, name) ? byKey[name] : undefined
    if (!order)
      return refuse('sort', { [index]: [`"${key}" is not a valid choice.`] })
    const sign = key.startsWith('-') ? -1 : 1
    return {
      name,
      compare: (a: FileRecord, b: FileRecord) => sign * order(a, b)
    }
  })
  if (new Set(sort).size < sort.length)
    refuse('sort', ['Sort keys must be unique.'])
  const names = keys.map(({ name }) => name)
  const twice = names.filter((name, index) => names.indexOf(name) < index)
  if (twice.length > 0)
    refuse('sort', [`Cannot use both directions for: ${pythonList(twice)}.`])
  return (a: FileRecord, b: FileRecord) => {
    for (const { compare } of keys) {
      const result = compare(a, b)
      if (result !== 0) return result
    }
    return 0
  }
}

const integer = (query: URLSearchParams, name: string, fallback: number) => {
  const value = query.get(name) ?? String(fallback)
  return /^-?\d+$/.test(value)
    ? Number(value)
    : refuse(name, ['A valid integer is required.'])
}

const parsePage = (query: URLSearchParams) => {
  const limit = integer(query, 'limit', 20)
  const offset = integer(query, 'offset', 0)
  if (limit < 1)
    refuse('limit', ['Ensure this value is greater than or equal to 1.'])
  if (limit > 100)
    refuse('limit', ['Ensure this value is less than or equal to 100.'])
  if (offset < 0)
    refuse('offset', ['Ensure this value is greater than or equal to 0.'])
  if (offset + limit > 1000)
    refuse('offset', ['offset + limit must be <= 1000.'])
  return { limit, offset }
}

const parseConditions = (body: Record<string, unknown>) => {
  const conditions = Object.entries(CONDITIONS).flatMap(([field, parse]) =>
    body[field] === undefined ? [] : (parse(body[field]) ?? [])
  )
  if (conditions.length === 0)
    throw new InvalidSearch(
      nonField('At least one search criterion must be specified.')
    )
  const { phrase, exact } = body
  const both =
    isRecord(phrase) && isRecord(exact)
      ? Object.keys(phrase).filter((field) => Object.hasOwn(exact, field))
      : []
  if (both.length > 0)
    throw new InvalidSearch(
      nonField(
        `Fields cannot appear in both phrase and exact: ${pythonList(both)}.`
      )
    )
  return conditions
}

/** What the index holds: the current files, or older ones under `searchLag`. */
const indexedFiles = (session: Session) => {
  const index = session.searchIndex
  if (!index) return [...session.files.values()]
  index.searches -= 1
  if (index.searches === 0) session.searchIndex = undefined
  return index.files
}

const searchFiles = async ({ request, session, publicKey }: RestContext) => {
  const { limit, offset } = parsePage(new URL(request.url).searchParams)
  const body = (await jsonRecord(request)) ?? {}
  const conditions = parseConditions(body)
  if (body.fuzziness !== undefined && typeof body.fuzziness !== 'boolean')
    refuse('fuzziness', ['Must be a valid boolean.'])
  const order = parseSort(body)

  const matches = indexedFiles(session)
    .filter((file) => isVisibleTo(file, publicKey))
    .flatMap((file) => {
      const verdicts = conditions.map((condition) => condition(file))
      if (verdicts.includes(false)) return []
      const highlight: Highlight = Object.assign({}, ...verdicts)
      return [{ file, highlight }]
    })
    .toSorted((a, b) => order(a.file, b.file))

  const end = offset + limit
  return restJson({
    next:
      end < matches.length && end + limit <= 1000
        ? linkTo(request, { limit, offset: end })
        : null,
    previous:
      offset > 0
        ? linkTo(request, { limit, offset: Math.max(0, offset - limit) })
        : null,
    total: matches.length,
    per_page: limit,
    results: matches.slice(offset, end).flatMap(({ file, highlight }) => {
      // The index only says which files match; one deleted since is dropped.
      const current = fileOf(session, file.uuid, publicKey)
      return current
        ? [
            {
              ...restFile(request, current),
              highlight
            }
          ]
        : []
    })
  })
}

export const searchRoutes: Route[] = [
  route(
    'POST',
    '/files/search/',
    rest(async (context) => {
      try {
        return await searchFiles(context)
      } catch (error) {
        if (error instanceof InvalidSearch) return restJson(error.errors, 400)
        throw error
      }
    })
  )
]
