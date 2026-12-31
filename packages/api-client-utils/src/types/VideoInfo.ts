export type AudioInfo = {
  bitrate: number | null
  codec: string | null
  sampleRate: number | null
  channels: number | null
}

/** The older format of the Upload API's `videoInfo`, with a single stream each. */
export type VideoInfo = {
  duration: number
  format: string
  bitrate: number
  audio: AudioInfo | null
  video: {
    height: number
    width: number
    frameRate: number
    bitrate: number
    codec: string
  }
}
