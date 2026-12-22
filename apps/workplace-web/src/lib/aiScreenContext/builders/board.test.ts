// 게시판 화면 컨텍스트 builder 단위 테스트(WP-3158).
import { describe, expect, it } from 'vitest'

import { buildBoardContext } from './board'

describe('buildBoardContext', () => {
  it('목록 이름·검색어·건수', () => {
    expect(buildBoardContext({ label: '공지사항', q: '휴무', count: 3, hasMore: false })).toEqual({
      view: '게시판',
      scope: { label: '공지사항', facts: [{ label: '검색어', value: '휴무' }], count: 3, hasMore: false },
    })
  })
  it('조회 전에는 건수·hasMore 를 보내지 않는다', () => {
    const scope = buildBoardContext({ label: '최근 글', q: '' }).scope!
    expect(scope).not.toHaveProperty('count')
    expect(scope).not.toHaveProperty('hasMore')
  })
})
