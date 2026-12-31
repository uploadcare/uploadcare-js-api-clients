import { describe, it } from 'vitest'
import { expectTypeOf } from 'expect-type'
import { ContentVideoInfo } from './ContentInfo'
import { VideoInfo } from './VideoInfo'

describe('ContentInfo', () => {
  it('should have lists of streams, unlike the older videoInfo', () => {
    expectTypeOf<
      ContentVideoInfo['video'][number]['width']
    >().toEqualTypeOf<number>()
    expectTypeOf<ContentVideoInfo['audio'][number]['channels']>().toEqualTypeOf<
      number | null
    >()
    expectTypeOf<ContentVideoInfo['duration']>().toEqualTypeOf<number | null>()
    expectTypeOf<ContentVideoInfo['video']>().not.toHaveProperty('width')
    expectTypeOf<NonNullable<VideoInfo['audio']>['channels']>().toEqualTypeOf<
      string | null
    >()
    expectTypeOf<VideoInfo['video']['width']>().toEqualTypeOf<number>()
  })
})
