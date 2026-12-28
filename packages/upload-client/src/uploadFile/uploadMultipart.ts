import {
  CustomUserAgent,
  Metadata,
  StoreValue,
  Tags
} from '@uploadcare/api-client-utils'
import multipartComplete from '../api/multipartComplete'
import multipartStart from '../api/multipartStart'
import multipartUpload, {
  MultipartUploadOptions,
  MultipartUploadResponse
} from '../api/multipartUpload'
import defaultSettings from '../defaultSettings'
import { isReadyPoll } from '../tools/isReadyPoll'
import runWithConcurrency from '../tools/runWithConcurrency'
import { UploadcareFile } from '../tools/UploadcareFile'
import { toUploadcareFile } from '../tools/toUploadcareFile'
import { prepareChunks } from './prepareChunks.node'

import {
  ComputableProgressInfo,
  ProgressCallback,
  UnknownProgressInfo
} from '../api/types'
import { getContentType } from '../tools/getContentType'
import { getFileName } from '../tools/getFileName'
import { getFileSize } from '../tools/getFileSize'
import { AuthToken, Sliceable, SupportedFileInput } from '../types'

export type MultipartOptions = {
  publicKey: string
  contentType?: string
  multipartChunkSize?: number
  fileName?: string
  fileSize?: number
  baseURL?: string
  secureSignature?: string
  secureExpire?: string
  authToken?: AuthToken
  store?: StoreValue
  signal?: AbortSignal
  onProgress?: ProgressCallback<ComputableProgressInfo>
  source?: string
  integration?: string
  userAgent?: CustomUserAgent
  retryThrottledRequestMaxTimes?: number
  retryNetworkErrorMaxTimes?: number
  maxConcurrentRequests?: number
  baseCDN?: string
  prefixedBaseCDN?: string
  metadata?: Metadata
  tags?: Tags
}

const uploadPart = (
  chunk: Buffer | Blob,
  url: string,
  {
    publicKey,
    contentType,
    onProgress,
    signal,
    integration,
    retryThrottledRequestMaxTimes,
    retryNetworkErrorMaxTimes
  }: MultipartUploadOptions
): Promise<MultipartUploadResponse> =>
  multipartUpload(chunk, url, {
    publicKey,
    contentType,
    onProgress,
    signal,
    integration,
    retryThrottledRequestMaxTimes,
    retryNetworkErrorMaxTimes
  })

/** Uploads `size` bytes, asking `getChunk` for the parts in order. */
export const uploadParts = async (
  getChunk: (index: number) => Sliceable | Promise<Sliceable>,
  size: number,
  {
    publicKey,

    fileName,
    baseURL,
    secureSignature,
    secureExpire,
    authToken,
    store,

    signal,
    onProgress,

    source,
    integration,
    userAgent,

    retryThrottledRequestMaxTimes,
    retryNetworkErrorMaxTimes,

    contentType,
    multipartChunkSize = defaultSettings.multipartChunkSize,
    maxConcurrentRequests = defaultSettings.maxConcurrentRequests,

    baseCDN,
    prefixedBaseCDN,
    metadata,
    tags
  }: MultipartOptions
): Promise<UploadcareFile> => {
  let progressValues: number[]
  const createProgressHandler = (
    totalChunks: number,
    chunkIdx: number
  ): ProgressCallback | undefined => {
    if (!onProgress) return
    if (!progressValues) {
      progressValues = Array(totalChunks).fill(0)
    }

    const sum = (values: number[]): number =>
      values.reduce((sum, next) => sum + next, 0)

    return (info: ComputableProgressInfo | UnknownProgressInfo): void => {
      if (!info.isComputable) {
        return
      }
      progressValues[chunkIdx] = info.value
      onProgress({
        isComputable: true,
        value: sum(progressValues) / totalChunks
      })
    }
  }

  return multipartStart(size, {
    publicKey,
    contentType,
    fileName,
    baseURL,
    secureSignature,
    secureExpire,
    authToken,
    store,
    signal,
    source,
    integration,
    userAgent,
    retryThrottledRequestMaxTimes,
    retryNetworkErrorMaxTimes,
    metadata,
    tags,
    multipartChunkSize
  })
    .then(async ({ uuid, parts }) => {
      return Promise.all([
        uuid,
        runWithConcurrency(
          maxConcurrentRequests,
          parts.map(
            (url, index) => async (): Promise<MultipartUploadResponse> =>
              uploadPart(await getChunk(index), url, {
                publicKey,
                contentType,
                onProgress: createProgressHandler(parts.length, index),
                signal,
                integration,
                retryThrottledRequestMaxTimes,
                retryNetworkErrorMaxTimes
              })
          )
        )
      ])
    })
    .then(([uuid]) =>
      multipartComplete(uuid, {
        publicKey,
        baseURL,
        authToken,
        source,
        integration,
        userAgent,
        retryThrottledRequestMaxTimes,
        retryNetworkErrorMaxTimes
      })
    )
    .then((fileInfo) => {
      if (fileInfo.isReady) {
        return fileInfo
      }
      return isReadyPoll(fileInfo.uuid, {
        publicKey,
        baseURL,
        authToken,
        source,
        integration,
        userAgent,
        retryThrottledRequestMaxTimes,
        retryNetworkErrorMaxTimes,
        onProgress,
        signal
      })
    })
    .then((fileInfo) =>
      toUploadcareFile(fileInfo, { publicKey, baseCDN, prefixedBaseCDN })
    )
}

export const uploadMultipart = async (
  file: SupportedFileInput,
  options: MultipartOptions
): Promise<UploadcareFile> => {
  const { fileSize, multipartChunkSize = defaultSettings.multipartChunkSize } =
    options
  const size = fileSize ?? (await getFileSize(file))

  return uploadParts(
    await prepareChunks(file, size, multipartChunkSize),
    size,
    {
      ...options,
      contentType: options.contentType || getContentType(file),
      fileName: options.fileName || getFileName(file)
    }
  )
}
