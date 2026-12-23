import { describe, expect, test } from 'vitest'

import { thumbnailRefetchInterval } from './driveThumbnail'

describe('thumbnailRefetchInterval', () => {
  test('곧 만들어질 것이 아니면 다시 묻지 않는다', () => {
    expect(thumbnailRefetchInterval(null, 1)).toBe(false)
    expect(thumbnailRefetchInterval(undefined, 0)).toBe(false)
  })

  test('처음 네 번은 서버가 준 간격, 그 뒤로는 네 번마다 두 배로 늘려 5분에서 멈춘다', () => {
    expect(thumbnailRefetchInterval(30_000, 1)).toBe(30_000)
    expect(thumbnailRefetchInterval(30_000, 4)).toBe(30_000)
    expect(thumbnailRefetchInterval(30_000, 5)).toBe(60_000)
    expect(thumbnailRefetchInterval(30_000, 9)).toBe(120_000)
    expect(thumbnailRefetchInterval(30_000, 100)).toBe(300_000)
  })
})
