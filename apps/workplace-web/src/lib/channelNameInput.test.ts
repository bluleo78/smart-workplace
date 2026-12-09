// 채널 이름 입력 규칙 순수 함수 테스트(WP-2583).
import { describe, expect, test } from 'vitest'

import { stripChannelNamePrefix } from './channelNameInput'

describe('stripChannelNamePrefix', () => {
  test('앞쪽 # 을 뗀다', () => {
    expect(stripChannelNamePrefix('#팀')).toBe('팀')
  })
  test('여러 # 과 공백을 모두 뗀다', () => {
    expect(stripChannelNamePrefix('## 팀')).toBe('팀')
  })
  test('끝의 # 은 이름의 일부라 둔다', () => {
    expect(stripChannelNamePrefix('C#')).toBe('C#')
  })
  test('# 만 있으면 빈 문자열', () => {
    expect(stripChannelNamePrefix('#')).toBe('')
  })
})
