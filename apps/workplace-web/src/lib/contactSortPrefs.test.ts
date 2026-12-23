// @vitest-environment jsdom
// 외부 연락처 보기 방식 저장(WP-3320) — 사용자·워크스페이스별 키, 깨진 값·저장소 예외는 이름순.
import { afterEach, expect, test, vi } from 'vitest'

import { effectiveContactSort, readContactSort, writeContactSort } from './contactSortPrefs'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

test('저장한 값은 사용자·워크스페이스별 키로 읽는다', () => {
  writeContactSort(3, 7, 'organization')
  expect(localStorage.getItem('contacts-external-sort:3:7')).toBe('organization')
  expect(readContactSort(3, 7)).toBe('organization')
  expect(readContactSort(3, 8)).toBe('name')
  expect(readContactSort(4, 7)).toBe('name')
})

test('알 수 없는 값은 이름순', () => {
  localStorage.setItem('contacts-external-sort:3:7', 'company')
  expect(readContactSort(3, 7)).toBe('name')
})

test('저장소가 던져도 읽기는 이름순이고 쓰기는 조용히 넘어간다', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  expect(readContactSort(3, 7)).toBe('name')
  expect(() => writeContactSort(3, 7, 'organization')).not.toThrow()
})

test('외부 보기(그룹 아님)에서만 저장값이 적용된다', () => {
  expect(effectiveContactSort(null, 'EXTERNAL', 'organization')).toBe('organization')
  expect(effectiveContactSort(null, 'ALL', 'organization')).toBe('name')
  expect(effectiveContactSort(10, 'EXTERNAL', 'organization')).toBe('name')
})
