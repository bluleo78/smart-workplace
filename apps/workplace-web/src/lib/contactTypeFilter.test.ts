import { describe, expect, it } from 'vitest'

import { parseContactTypeFilter } from './contactTypeFilter'

// 연락처 type 파싱 (WP-3240) — 주소·위젯 인자의 type 이 알려진 값이 아니면 'ALL' 로 읽어야 한다.
describe('parseContactTypeFilter (WP-3240)', () => {
  it.each(['ALL', 'MEMBER', 'EXTERNAL', 'FAVORITE'])('알려진 값 %s 은 그대로 돌려준다', (value) => {
    expect(parseContactTypeFilter(value)).toBe(value)
  })

  // AI 위젯 인자처럼 대소문자·공백이 섞여 와도 뜻대로 읽는다.
  it.each([
    ['member', 'MEMBER'],
    [' MEMBER', 'MEMBER'],
    ['External ', 'EXTERNAL'],
    ['favorite', 'FAVORITE'],
  ])('대소문자·앞뒤 공백을 맞춰 %p 를 %s 로 읽는다', (value, expected) => {
    expect(parseContactTypeFilter(value)).toBe(expected)
  })

  it.each([null, undefined, '', '   ', 'foo', 'MEMBERS', 42, {}])('알려지지 않은 값 %p 은 ALL 로 읽는다', (value) => {
    expect(parseContactTypeFilter(value)).toBe('ALL')
  })
})
