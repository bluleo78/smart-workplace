// 구성원 역할·활성 저장 충돌 판정(WP-2919) — 409 + errors.code=MEMBER_CONFLICT 일 때만 true.
import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, test } from 'vitest'

import { isMemberConflict } from './memberConflict'

// 지정한 상태·본문의 Axios 오류를 만든다.
function axiosError(status: number, data: unknown): AxiosError {
  return new AxiosError('fail', undefined, undefined, undefined, { status, data } as AxiosResponse)
}

describe('isMemberConflict', () => {
  test('409 이고 errors.code 가 MEMBER_CONFLICT 면 true', () => {
    expect(isMemberConflict(axiosError(409, { message: 'x', errors: { code: 'MEMBER_CONFLICT' } }))).toBe(true)
  })
  test('409 여도 코드가 없거나 다른 코드면 false', () => {
    expect(isMemberConflict(axiosError(409, { message: 'x' }))).toBe(false)
    expect(isMemberConflict(axiosError(409, { message: 'x', errors: { code: 'EVENT_CONFLICT' } }))).toBe(false)
  })
  test('코드가 같아도 409 가 아니면 false', () => {
    expect(isMemberConflict(axiosError(400, { errors: { code: 'MEMBER_CONFLICT' } }))).toBe(false)
  })
  test('Axios 오류가 아니면 false', () => {
    expect(isMemberConflict(new Error('x'))).toBe(false)
    expect(isMemberConflict(null)).toBe(false)
  })
})
