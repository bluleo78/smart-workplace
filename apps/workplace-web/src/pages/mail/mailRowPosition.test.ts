// 창 렌더링(WP-3280) 목록 항목 속성·우클릭 메뉴 고정 행 순수 함수 테스트.
import { describe, expect, it } from 'vitest'

import { nextMenuRowId } from './mailRowPosition'

describe('nextMenuRowId', () => {
  it('메뉴를 연 행을 고정하고, 닫으면 푼다', () => {
    expect(nextMenuRowId(null, 1, true)).toBe(1)
    expect(nextMenuRowId(1, 2, true)).toBe(2)
    expect(nextMenuRowId(2, 2, false)).toBeNull()
  })

  it('다른 행의 메뉴가 닫히는 알림은 지금 고정을 지우지 않는다', () => {
    expect(nextMenuRowId(2, 1, false)).toBe(2)
  })
})
