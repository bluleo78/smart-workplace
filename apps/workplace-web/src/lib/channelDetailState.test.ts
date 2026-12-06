// @vitest-environment jsdom
// channelDetailView·useChannelDetailView — 받아 둔 상세 + 일시 오류는 화면 유지, 영구 4xx 는 찾을 수 없음,
// 받아 둔 상세 없는 첫 조회의 일시 오류는 불러오기 실패 안내(WP-2455·WP-2456).

import { renderHook } from '@testing-library/react'
import { AxiosError } from 'axios'
import { describe, expect, test } from 'vitest'

import { httpError } from '@/test/httpError'

import { channelDetailView, useChannelDetailView } from './channelDetailState'

/** 응답이 없는 네트워크 오류. */
function networkErr() {
  return new AxiosError('Network Error', 'ERR_NETWORK')
}

describe('channelDetailView', () => {
  const v = (hasData: boolean, error: unknown, isError = true) => channelDetailView({ validId: true, isError, hasData, error })
  test('번호가 잘못되면 not-found', () => expect(channelDetailView({ validId: false, isError: false, hasData: false, error: null })).toBe('not-found'))
  test('오류 없음(데이터 있음)은 page', () => expect(v(true, null, false)).toBe('page'))
  test('오류 없음 + 데이터 없음(불러오는 중)은 page', () => expect(v(false, null, false)).toBe('page'))
  test('데이터 없음 + 500 은 load-error', () => expect(v(false, httpError(500))).toBe('load-error'))
  test('데이터 없음 + 네트워크 오류는 load-error', () => expect(v(false, networkErr())).toBe('load-error'))
  test('데이터 없음 + 404 는 not-found', () => expect(v(false, httpError(404))).toBe('not-found'))
  test('데이터 없음 + 403 은 not-found', () => expect(v(false, httpError(403))).toBe('not-found'))
  test('데이터 없음 + axios 아닌 오류는 not-found', () => expect(v(false, new TypeError('x'))).toBe('not-found'))
  test('데이터 있음 + 500 은 page', () => expect(v(true, httpError(500))).toBe('page'))
  test('데이터 있음 + 네트워크 오류는 page', () => expect(v(true, networkErr())).toBe('page'))
  test('데이터 있음 + 404 는 not-found', () => expect(v(true, httpError(404))).toBe('not-found'))
  test('데이터 있음 + 403 은 not-found', () => expect(v(true, httpError(403))).toBe('not-found'))
  test('데이터 있음 + axios 아닌 오류는 not-found', () => expect(v(true, new TypeError('x'))).toBe('not-found'))
})

describe('useChannelDetailView', () => {
  type Q = { data?: unknown; isError: boolean; error: unknown; errorUpdateCount: number }
  test('다시 부르는 중(isError false, data 없음, errorUpdateCount>0)이면 마지막 갈래를 잇는다', () => {
    const { result, rerender } = renderHook(({ q }: { q: Q }) => useChannelDetailView(q, true, 1), {
      initialProps: { q: { isError: true, error: httpError(500), errorUpdateCount: 1 } as Q },
    })
    expect(result.current).toBe('load-error')
    rerender({ q: { isError: false, error: null, errorUpdateCount: 1 } })
    expect(result.current).toBe('load-error')
  })
  test('key 가 바뀌면 앞 갈래를 잇지 않는다', () => {
    const { result, rerender } = renderHook(({ q, k }: { q: Q; k: number }) => useChannelDetailView(q, true, k), {
      initialProps: { q: { isError: true, error: httpError(500), errorUpdateCount: 1 } as Q, k: 1 },
    })
    expect(result.current).toBe('load-error')
    rerender({ q: { isError: false, error: null, errorUpdateCount: 1 }, k: 2 })
    expect(result.current).toBe('page')
  })
  test('첫 조회 전(errorUpdateCount 0)은 page', () => {
    const { result } = renderHook(() => useChannelDetailView({ isError: false, error: null, errorUpdateCount: 0 }, true, 1))
    expect(result.current).toBe('page')
  })
  test('validId 가 거짓이면 언제나 not-found', () => {
    const { result } = renderHook(() => useChannelDetailView({ isError: false, error: null, errorUpdateCount: 0 }, false, 1))
    expect(result.current).toBe('not-found')
  })
})
