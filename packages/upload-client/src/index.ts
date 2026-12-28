/* Low-Level API */
export {
  default as base,
  type BaseOptions,
  type BaseResponse
} from './api/base'
export {
  default as fromUrl,
  type FromUrlOptions,
  type FromUrlResponse,
  type FromUrlSuccessResponse,
  type FileInfoResponse,
  type TokenResponse,
  type TypeEnum
} from './api/fromUrl'
export {
  default as fromUrlStatus,
  type FromUrlStatusOptions,
  type FromUrlStatusResponse,
  type StatusUnknownResponse,
  type StatusWaitingResponse,
  type StatusProgressResponse,
  type StatusErrorResponse,
  type StatusSuccessResponse,
  type Status
} from './api/fromUrlStatus'
export { default as group, type GroupOptions } from './api/group'
export { default as groupInfo, type GroupInfoOptions } from './api/groupInfo'
export { default as info, type InfoOptions } from './api/info'
export {
  default as multipartStart,
  type MultipartStartOptions,
  type MultipartStartResponse,
  type MultipartPart
} from './api/multipartStart'
export {
  default as multipartUpload,
  type MultipartUploadOptions,
  type MultipartUploadResponse
} from './api/multipartUpload'
export {
  default as multipartComplete,
  type MultipartCompleteOptions
} from './api/multipartComplete'

/* High-Level API */
export { uploadFile, type FileFromOptions } from './uploadFile'
export { uploadDirect, type DirectOptions } from './uploadFile/uploadDirect'
export {
  uploadFromUploaded,
  type FromUploadedOptions
} from './uploadFile/uploadFromUploaded'
export {
  uploadFromUrl,
  type UploadFromUrlOptions
} from './uploadFile/uploadFromUrl'
export {
  uploadMultipart,
  type MultipartOptions
} from './uploadFile/uploadMultipart'
export {
  uploadStream,
  type StreamOptions
} from './uploadFile/uploadStream.node'
export { uploadFileGroup, type GroupFromOptions } from './uploadFileGroup'

/* Helpers */
export { default as UploadClient } from './UploadClient'
export {
  getUserAgent,
  NetworkError,
  Metadata,
  Tags,
  ContentInfo,
  ImageInfo,
  MimeInfo,
  VideoInfo,
  GeoLocation,
  AudioInfo,
  CustomUserAgent,
  CustomUserAgentFn,
  CustomUserAgentOptions,
  GetUserAgentOptions,
  CancelError,
  UploadcareError,
  camelizeKeys,
  Camelize,
  camelizeString,
  SnakeCasedPropertiesDeep,
  poll,
  PollCheckFunction
} from '@uploadcare/api-client-utils'
export { Queue, Task } from './tools/Queue'

import { NetworkError } from '@uploadcare/api-client-utils'
/** @deprecated Please use NetworkError instead. */
export const UploadcareNetworkError = NetworkError

/* Types */
export { Headers, ErrorRequestInfo } from './request/types'
export { UploadcareFile } from './tools/UploadcareFile'
export { UploadcareGroup } from './tools/UploadcareGroup'
export { UploadError, ErrorResponseInfo } from './tools/UploadError'
export { ServerErrorCode } from './tools/ServerErrorCode'
export { AuthError, AuthErrorCode } from './tools/AuthError'
// Thrown where the token function is called, which is `@uploadcare/signed-uploads`
// in the `AuthTokenCache` case and here otherwise. Re-exported so catching it
// needs no second package.
export { AuthTokenResolverError } from '@uploadcare/signed-uploads/client'
// An `authToken` may be a plain token or a resolver, so anything that
// authenticates its own requests alongside this client needs to collapse the
// two the same way.
export {
  resolveAuthToken,
  isAuthTokenResolver,
  normalizeAuthToken
} from './tools/resolveAuthToken'

import { UploadError } from './tools/UploadError'
/** @deprecated Please use UploadError instead. */
export const UploadClientError = UploadError

export {
  Settings,
  AuthToken,
  AuthTokenProvider,
  AuthTokenResolver,
  SupportedFileInput
} from './types'
export {
  NodeFile as NodeFile,
  NodeStream,
  BrowserFile as BrowserFile,
  ReactNativeAsset,
  Sliceable
} from './types'
export {
  FileInfo,
  GroupId,
  GroupInfo,
  GroupFileInfo,
  Token,
  Url,
  Uuid,
  ProgressCallback,
  ComputableProgressInfo,
  UnknownProgressInfo
} from './api/types'
export { isReadyPoll, IsReadyPoolOptions } from './tools/isReadyPoll'
