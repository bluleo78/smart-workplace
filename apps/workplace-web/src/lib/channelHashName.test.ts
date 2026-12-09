import { describe, expect, test } from 'vitest'

import { channelBareName, channelHashName } from './channelHashName'

describe('channelHashName', () => {
  test('# 으로 시작하지 않으면 # 을 붙인다', () => {
    expect(channelHashName('일반')).toBe('#일반')
  })
  test('이미 # 으로 시작하면 덧붙이지 않는다', () => {
    expect(channelHashName('#테스트해시')).toBe('#테스트해시')
    expect(channelHashName('##이중')).toBe('##이중')
    expect(channelHashName('#')).toBe('#')
  })
  test('띄어 쓰는 자리도 이미 # 이면 덧붙이지 않는다', () => {
    expect(channelHashName('일반', ' ')).toBe('# 일반')
    expect(channelHashName('#테스트해시', ' ')).toBe('#테스트해시')
  })
  test('빈 이름·null 은 # 만 돌려준다(깨지지 않는다)', () => {
    expect(channelHashName('')).toBe('#')
    expect(channelHashName(null)).toBe('#')
    expect(channelHashName(undefined, ' ')).toBe('# ')
  })
})

// WP-2581 리뷰 후속: # 아이콘 옆 이름 — 앞 # 하나만 뗀다.
describe('channelBareName', () => {
  test('# 으로 시작하면 앞 # 하나를 뗀다', () => {
    expect(channelBareName('#공지')).toBe('공지')
    expect(channelBareName('##이중')).toBe('#이중')
  })
  test('# 뒤 공백도 함께 뗀다', () => {
    expect(channelBareName('# 공지')).toBe('공지')
    expect(channelBareName('#  제품-일반')).toBe('제품-일반')
  })
  test('# 으로 시작하지 않으면 그대로 둔다', () => {
    expect(channelBareName('일반')).toBe('일반')
  })
  test('# 하나·빈 이름·null 은 비우지 않고 원래대로 둔다', () => {
    expect(channelBareName('#')).toBe('#')
    expect(channelBareName('# ')).toBe('# ')
    expect(channelBareName('')).toBe('')
    expect(channelBareName(null)).toBe('')
  })
})
