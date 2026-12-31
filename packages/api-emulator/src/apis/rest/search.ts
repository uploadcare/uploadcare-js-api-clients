import { isRecord, jsonRecord } from '../../core/body.js'
import { route, type Route } from '../../core/router.js'
import {
  fileOf,
  isVisibleTo,
  type Session,
  type FileRecord,
  UUID
} from '../../state/store.js'
import { normalizeTags, tagProblem } from '../../state/tags.js'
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
 * `POST /files/search/`, by https://uploadcare.com/docs/file-search/. A full-text
 * condition matches when any of its words is part of a word in the field,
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

/**
 * The words of a text: split at anything but letters and digits, between those
 * two, and where the case goes up.
 */
const WORDS = /\p{Lu}*[^\P{L}\p{Lu}]+|\p{Lu}+|\p{N}+/gu

/** `text` with the words that contain one of `parts` in `<em>`, if any does. */
const mark = (text: string, parts: string[]) => {
  const marked = text.replace(WORDS, (word) =>
    parts.some((part) => word.toLowerCase().includes(part))
      ? `<em>${word}</em>`
      : word
  )
  return marked === text ? undefined : marked
}

const FULL_TEXT: Record<
  string,
  (file: FileRecord, parts: string[]) => Highlight | undefined
> = {
  original_filename: (file, parts) => {
    const marked = mark(file.name, parts)
    return marked === undefined ? undefined : { original_filename: [marked] }
  },
  detected_mime_type: (file, parts) => {
    const marked = mark(file.mimeType, parts)
    return marked === undefined ? undefined : { detected_mime_type: [marked] }
  },
  // Keys are searched and marked too.
  metadata: (file, parts) => {
    const marked = Object.entries(file.metadata).flatMap(
      ([key, value]): [string, string][] =>
        mark(`${key}:${value}`, parts) === undefined
          ? []
          : [[mark(key, parts) ?? key, mark(value, parts) ?? value]]
    )
    return marked.length > 0
      ? { metadata: Object.fromEntries(marked) }
      : undefined
  }
}

/** Words under this length can't be found, and don't stop the others. */
const MIN_LENGTH = 4

/** `undefined` for a value too short to search for. */
const partsOf = (value: unknown) =>
  typeof value === 'string' && value.trim().length >= MIN_LENGTH
    ? (value.match(WORDS) ?? [])
        .filter((word) => word.length >= MIN_LENGTH)
        .map((word) => word.toLowerCase())
    : undefined

const TOO_SHORT = ['Must be at least 4 characters.']

/** Whether `query` is the file's uuid, which also makes it the best match. */
const isUuidOf = (query: unknown, file: FileRecord) =>
  typeof query === 'string' && query.trim().toLowerCase() === file.uuid

const parseQuery = (value: unknown): Condition => {
  const parts = partsOf(value) ?? refuse('query', TOO_SHORT)
  return (file) => {
    const found = Object.values(FULL_TEXT).flatMap(
      (search) => search(file, parts) ?? []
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
      const parts = partsOf(text) ?? refuse('phrase', { [field]: TOO_SHORT })
      return [(file: FileRecord) => search(file, parts)]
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
      if (!compare || bound === null) return []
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
  const list = (name: string) => {
    const fail = (errors: FieldErrors) => refuse('tags', { [name]: errors })
    const tags = strings(given[name] ?? [], fail, {
      max: 50,
      problemOf: (tag) => {
        if (!tag.trim()) return 'This field may not be blank.'
        return tag.trim().length > 100
          ? 'Ensure this field has no more than 100 characters.'
          : undefined
      }
    })
    const problem = tags.map(tagProblem).find(Boolean)
    if (problem !== undefined) return fail([pythonList([problem])])
    return normalizeTags(tags)
  }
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

/**
 * `score` alone has the best match first. Every match scores the same here but
 * the file whose uuid `query` is.
 */
const orders = (query: unknown): Record<string, Order> => ({
  score: (a, b) => Number(isUuidOf(query, b)) - Number(isUuidOf(query, a)),
  datetime_uploaded: (a, b) => byText(a.datetimeUploaded, b.datetimeUploaded),
  size: (a, b) => a.size - b.size,
  original_filename: (a, b) => byText(a.name, b.name)
})

const parseSort = (body: Record<string, unknown>) => {
  const sort = strings(
    body.sort ?? ['score'],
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
    return byText(a.uuid, b.uuid)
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
  const conditions = Object.entries(CONDITIONS).flatMap(([field, parse]) => {
    const value = body[field]
    const isGiven =
      value !== undefined && !(field === 'is_image' && value === null)
    return isGiven ? (parse(value) ?? []) : []
  })
  if (conditions.length === 0)
    throw new InvalidSearch(
      nonField('At least one search criterion must be specified.')
    )
  const { phrase, exact } = body
  const both =
    isRecord(phrase) && isRecord(exact)
      ? Object.keys(FULL_TEXT).filter(
          (field) =>
            Object.hasOwn(phrase, field) &&
            Object.keys(exact).some((key) => key.replace(/\[.*/, '') === field)
        )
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

  // A uuid as the only criterion is looked up, not searched for, so it doesn't
  // use up a `searchLag` turn. Past the first result it's a search like any other.
  const asked = typeof body.query === 'string' ? body.query.trim() : ''
  const isAlone = UUID.test(asked) && conditions.length === 1 && offset === 0
  const named = isAlone && fileOf(session, asked.toLowerCase(), publicKey)
  if (named)
    return restJson({
      next: null,
      previous: null,
      total: 1,
      per_page: limit,
      results: [{ ...restFile(request, named), highlight: {} }]
    })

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
  const page = matches.slice(offset, end)
  // The index only says which files match; one deleted since is left out.
  const results = page.flatMap(({ file: { uuid }, highlight }) => {
    const current = fileOf(session, uuid, publicKey)
    return current ? [{ ...restFile(request, current), highlight }] : []
  })
  // Only of this page, like in the API: nobody checks the others.
  const total = matches.length - (page.length - results.length)
  return restJson({
    next:
      end < total && end + limit <= 1000
        ? linkTo(request, { limit, offset: end })
        : null,
    previous:
      offset > 0
        ? linkTo(request, { limit, offset: Math.max(0, offset - limit) })
        : null,
    total,
    per_page: limit,
    results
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
