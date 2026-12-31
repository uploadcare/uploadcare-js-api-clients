import { ImageInfo } from './ImageInfo'
import { AudioInfo } from './VideoInfo'

type MimeInfo = { mime: string; type: string; subtype: string }

/** The video in `contentInfo`, with a list of streams each. */
export type ContentVideoInfo = {
  duration: number | null
  format: string
  bitrate: number | null
  /** `channels` is a number here, and a text in `videoInfo`. */
  audio: (Omit<AudioInfo, 'channels'> & { channels: number | null })[]
  video: {
    height: number
    width: number
    frameRate: number
    bitrate: number | null
    codec: string | null
  }[]
}

export type ContentInfo = {
  mime?: MimeInfo
  image?: ImageInfo
  video?: ContentVideoInfo
}
