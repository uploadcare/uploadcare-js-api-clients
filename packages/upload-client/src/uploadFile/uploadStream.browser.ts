import type * as node from './uploadStream.node'

export type StreamOptions = node.StreamOptions

// Same signatures as the Node build. A browser reads files from the disk piece
// by piece already, so there nothing counts as a stream to upload.
export const isStream = (() => false) as unknown as typeof node.isStream

export const uploadStream: typeof node.uploadStream = async () => {
  throw new TypeError('Uploading from a stream is not supported')
}
