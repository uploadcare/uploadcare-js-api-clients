/** What the REST API answers about the fields of a body it refuses. */
export type FieldErrors = string | string[] | { [field: string]: FieldErrors }

/** Python's name for a JSON value's type: the API's sentences quote it. */
export const typeName = (value: unknown) => {
  if (value === null) return 'NoneType'
  if (Array.isArray(value)) return 'list'
  if (typeof value === 'string') return 'str'
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'number')
    return Number.isInteger(value) ? 'int' : 'float'
  return 'dict'
}

/** `problemOf` every item, by index; `undefined` if none has one. */
export const itemProblems = (
  items: readonly string[],
  problemOf: (item: string) => string | undefined
): FieldErrors | undefined => {
  const problems = items.flatMap((item, index): [number, string[]][] => {
    const problem = problemOf(item)
    return problem === undefined ? [] : [[index, [problem]]]
  })
  return problems.length > 0 ? Object.fromEntries(problems) : undefined
}

export const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/** Why `value` isn't {@link isStrings}. */
export const listProblem = (value: unknown): FieldErrors => {
  if (value === undefined) return ['This field is required.']
  if (value === null) return ['This field may not be null.']
  if (!Array.isArray(value))
    return [`Expected a list of items but got type "${typeName(value)}".`]
  return Object.fromEntries(
    value.flatMap((item, index) =>
      typeof item === 'string'
        ? []
        : [
            [
              index,
              [
                item === null
                  ? 'This field may not be null.'
                  : 'Not a valid string.'
              ]
            ]
          ]
    )
  )
}
