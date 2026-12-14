// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'

import { cachedDateFormatter } from './dateFormatterCache'

describe('미니 달력 포맷터 캐시', () => {
  test('같은 로케일·옵션은 같은 Intl.DateTimeFormat 인스턴스를 쓴다', () => {
    const a = cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long' })
    const b = cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long' })
    expect(a).toBe(b)
    expect(a).not.toBe(cachedDateFormatter('ko-KR', { weekday: 'long' }))
    expect(a).not.toBe(cachedDateFormatter('en-US', { year: 'numeric', month: 'long' }))
  })
  // 캐시가 교체 전 toLocale*String 호출(shadcn Calendar 원래 코드)과 같은 글자를 내는지 비교하려고 직접 부른다.
  /* eslint-disable no-restricted-syntax */
  test('캐시 인스턴스의 출력이 표준 Intl 결과와 같다', () => {
    const d = new Date(2026, 11, 13)
    expect(cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long' }).format(d))
      .toBe(new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long' }).format(d))
    expect(cachedDateFormatter('ko-KR', { weekday: 'long' }).format(d))
      .toBe(d.toLocaleDateString('ko-KR', { weekday: 'long' }))
    expect(cachedDateFormatter('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(d))
      .toBe(d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }))
    expect(cachedDateFormatter('default', { month: 'short' }).format(d))
      .toBe(d.toLocaleString('default', { month: 'short' }))
    expect(cachedDateFormatter('default', {}).format(d))
      .toBe(d.toLocaleDateString())
  })
  /* eslint-enable no-restricted-syntax */
})
