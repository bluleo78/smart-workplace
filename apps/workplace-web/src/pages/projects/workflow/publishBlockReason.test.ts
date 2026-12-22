import { describe, expect, it } from 'vitest'

import { publishBlockReasonText } from './publishBlockReason'

/** 게시 막힘 사유는 원인 하나에 사유 한 줄이 짝지어야 한다 — 두 곳에 조건이 갈리면 결함이 재발한다(WP-3150). */
const 없음 = { canManage: true, isLoggingOut: false, conflict: false, validationFailed: false, errorCount: 0 }

describe('publishBlockReasonText', () => {
  it('막히지 않았으면 사유를 만들지 않는다', () => {
    expect(publishBlockReasonText(없음)).toBeNull()
  })

  it('권한 없음이 가장 앞선다 — 다른 원인이 겹쳐도 권한 사유를 낸다', () => {
    expect(publishBlockReasonText({ ...없음, canManage: false, conflict: true, errorCount: 3 }))
      .toBe('워크플로우를 관리할 권한이 없습니다.')
  })

  it('로그아웃 중에는 로그아웃 사유를 낸다', () => {
    expect(publishBlockReasonText({ ...없음, isLoggingOut: true })).toBe('로그아웃 중이라 게시할 수 없습니다.')
  })

  it('초안 충돌이 있으면 「최신 초안 불러오기」 로 안내한다', () => {
    expect(publishBlockReasonText({ ...없음, conflict: true }))
      .toBe('초안 충돌이 있어 게시할 수 없습니다 — 「최신 초안 불러오기」로 맞춰 주세요.')
  })

  it('검사가 실패하면 재시도 위치를 함께 안내한다', () => {
    expect(publishBlockReasonText({ ...없음, validationFailed: true }))
      .toBe('검사에 실패해 게시할 수 없습니다 — 검사 배지에서 다시 시도해 주세요.')
  })

  it('검사 오류는 건수를 세어 문구에 넣는다', () => {
    expect(publishBlockReasonText({ ...없음, errorCount: 1 }))
      .toBe('검사 오류 1건이 있어 게시할 수 없습니다 — 오류를 먼저 고쳐 주세요.')
    expect(publishBlockReasonText({ ...없음, errorCount: 2 }))
      .toBe('검사 오류 2건이 있어 게시할 수 없습니다 — 오류를 먼저 고쳐 주세요.')
  })

  it('검사 실패가 오류보다 앞선다 — 재시도가 오류 고침보다 먼저다', () => {
    expect(publishBlockReasonText({ ...없음, validationFailed: true, errorCount: 5 }))
      .toBe('검사에 실패해 게시할 수 없습니다 — 검사 배지에서 다시 시도해 주세요.')
  })
})