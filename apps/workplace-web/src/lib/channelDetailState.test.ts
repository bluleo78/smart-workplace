// channelDetailNotFound — 받아 둔 상세 + 일시 오류는 화면 유지, 영구 4xx·첫 조회 실패는 찾을 수 없음(WP-2455).

import { AxiosError } from 'axios'
import { expect, test } from 'vitest'

import { channelDetailNotFound } from './channelDetailState'

/** 서버 응답이 있는 axios 오류. */
function axiosErr(status: number) {
  return new AxiosError('x', 'ERR', undefined, undefined, { status, data: {}, statusText: '', headers: {}, config: {} as never } as never)
}
/** 응답이 없는 네트워크 오류. */
function networkErr() {
  return new AxiosError('Network Error', 'ERR_NETWORK')
}

test('번호가 잘못되면 찾을 수 없음', () => expect(channelDetailNotFound({ validId: false, isError: false, hasData: false, error: null })).toBe(true))
test('오류가 없으면 찾을 수 없음이 아니다', () => expect(channelDetailNotFound({ validId: true, isError: false, hasData: true, error: null })).toBe(false))
test('받아 둔 상세 없이 실패하면(첫 조회 500) 찾을 수 없음', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: false, error: axiosErr(500) })).toBe(true))
test('받아 둔 상세 + 500 은 화면 유지', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: true, error: axiosErr(500) })).toBe(false))
test('받아 둔 상세 + 네트워크 오류는 화면 유지', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: true, error: networkErr() })).toBe(false))
test('받아 둔 상세 + 404 는 찾을 수 없음', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: true, error: axiosErr(404) })).toBe(true))
test('받아 둔 상세 + 403 은 찾을 수 없음', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: true, error: axiosErr(403) })).toBe(true))
test('axios 가 아닌 오류는 찾을 수 없음', () => expect(channelDetailNotFound({ validId: true, isError: true, hasData: true, error: new TypeError('x') })).toBe(true))
