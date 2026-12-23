import { camelizeKeys } from '@uploadcare/api-client-utils'
import { ApiRequest } from '../makeApiRequest'
import { checkCancellation } from '../tools/requestCancellation'
import { getAcceptHeader } from '../tools/getAcceptHeader'
import { RestClientError } from '../tools/RestClientError'
import { RestClientValidationError } from '../tools/RestClientValidationError'
import { ServerErrorResponse } from '../types/ServerErrorResponse'

type HandleResponseOptions = {
  apiRequest: ApiRequest
  okCodes: number[]
  camelize?: boolean
}

/**
 * Sub-objects whose keys are the caller's own data rather than the API's
 * vocabulary, so rewriting them would corrupt what the caller stored.
 */
const CAMELIZE_IGNORE_KEYS = ['metadata', 'problems', 'appdata']
const NO_CONTENT_STATUS = 204

const isJsonContentType = (type: string | null) =>
  type && ['application/json', getAcceptHeader()].includes(type)

export async function handleApiRequest<ResponseType>(
  options: HandleResponseOptions
): Promise<ResponseType> {
  try {
    return await readResponse<ResponseType>(options)
  } catch (error) {
    checkCancellation(options.apiRequest.request.signal)
    throw error
  } finally {
    options.apiRequest.dispose?.()
  }
}

async function readResponse<ResponseType>(
  options: HandleResponseOptions
): Promise<ResponseType> {
  const { apiRequest, okCodes, camelize = true } = options
  const { request, response } = apiRequest

  if (response.status === NO_CONTENT_STATUS) {
    return undefined as unknown as ResponseType
  }
  if (!isJsonContentType(response.headers.get('content-type'))) {
    throw new RestClientError(undefined, {
      response,
      request
    })
  }
  const json: unknown = await response.json()
  if (!okCodes.includes(response.status)) {
    const { detail } = json as ServerErrorResponse
    const errors = detail === undefined && RestClientValidationError.parse(json)
    if (errors) {
      throw new RestClientValidationError(errors, { response, request })
    }
    throw new RestClientError(detail, { response, request })
  }

  if (!camelize) {
    return json as ResponseType
  }

  return camelizeKeys<ResponseType>(json, {
    ignoreKeys: CAMELIZE_IGNORE_KEYS
  })
}
