// 조회 실패 표시 판정(WP-881) — 다시 부르는 동안(pending)에도 실패 안내가 남는지.
import { describe, expect, it } from 'vitest'

import { httpError } from '@/test/httpError'

import { failedWithoutData, showsLoadError, showsUnavailable } from './queryFailure'

describe('failedWithoutData / showsLoadError', () => {
  it('첫 조회 중(실패 전)은 실패가 아니다', () => {
    expect(failedWithoutData({ data: undefined, errorUpdateCount: 0 })).toBe(false)
    expect(showsLoadError({ data: undefined, errorUpdateCount: 0, isError: false })).toBe(false)
  })

  it('데이터 없이 실패했으면 다시 부르는 중(isError false)에도 실패로 본다', () => {
    expect(failedWithoutData({ data: undefined, errorUpdateCount: 1 })).toBe(true)
    expect(showsLoadError({ data: undefined, errorUpdateCount: 1, isError: false })).toBe(true)
  })

  it('다시 불러 데이터가 생기면 실패가 아니다', () => {
    expect(failedWithoutData({ data: [], errorUpdateCount: 1 })).toBe(false)
    expect(showsLoadError({ data: [], errorUpdateCount: 1, isError: false })).toBe(false)
  })

  it('placeholderData(이전 키 데이터)만 있으면 데이터가 없는 것으로 본다', () => {
    expect(failedWithoutData({ data: [1], isPlaceholderData: true, errorUpdateCount: 1 })).toBe(true)
  })

  it('데이터가 남은 재조회 실패는 showsLoadError 만 참(isError 그대로)', () => {
    expect(failedWithoutData({ data: [1], errorUpdateCount: 2 })).toBe(false)
    expect(showsLoadError({ data: [1], errorUpdateCount: 2, isError: true })).toBe(true)
  })
})

// WP-3057 리뷰 후속: 화면 전체 안내는 데이터 없이 실패했거나, 재조회가 403·404(권한 잃음·삭제)일 때만.
// 401(세션 만료)은 API 클라이언트의 토큰 갱신·로그인 흐름이 처리하므로 보던 화면을 지우지 않는다.
describe('showsUnavailable', () => {
  it('데이터 없이 실패하면 상태와 상관없이 안내', () => {
    expect(showsUnavailable({ data: undefined, errorUpdateCount: 1, isError: true, error: httpError(500) })).toBe(true)
  })

  it.each([403, 404])('데이터가 있어도 재조회가 %i 면 안내', (status) => {
    expect(showsUnavailable({ data: { id: 1 }, errorUpdateCount: 2, isError: true, error: httpError(status) })).toBe(true)
  })

  it.each([401, 500, 503])('데이터가 있는 채 재조회가 %i 면 보던 화면을 둔다', (status) => {
    expect(showsUnavailable({ data: { id: 1 }, errorUpdateCount: 2, isError: true, error: httpError(status) })).toBe(false)
  })
})
