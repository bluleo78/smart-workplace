import { describe, expect, test } from 'vitest'

import { closeFocusViewKey, pickCloseFocusRowId } from './mailCloseFocus'

// WP-3019: 메일 상세가 닫힌 뒤 초점을 받을 목록 행 id 를 정하는 규칙.
describe('pickCloseFocusRowId', () => {
  test('안 읽음은 그 메일 행', () => expect(pickCloseFocusRowId([6, 7, 8], 7, false)).toBe(7))
  test('안 읽음인데 목록에 없으면 null', () => expect(pickCloseFocusRowId([6, 8], 7, false)).toBeNull())
  test('빠지면 다음 행', () => expect(pickCloseFocusRowId([6, 7, 8], 7, true)).toBe(8))
  test('마지막이 빠지면 앞 행', () => expect(pickCloseFocusRowId([6, 7, 8], 8, true)).toBe(7))
  test('하나뿐이면 null', () => expect(pickCloseFocusRowId([7], 7, true)).toBeNull())
  test('목록에 없던 메일이 빠지면 null', () => expect(pickCloseFocusRowId([6, 8], 7, true)).toBeNull())
})

// WP-3019: 예약이 속한 보기 키 — 분류 탭만 바뀌면 같고, 폴더·보기가 바뀌면 다르다.
describe('closeFocusViewKey', () => {
  const key = (kind: Parameters<typeof closeFocusViewKey>[0]['kind'], folderId: number | null = null) => closeFocusViewKey({ kind, folderId })
  test('분류 탭(전체·업무·분류)은 같은 키', () => {
    expect(key('all')).toBe(key('work'))
    expect(key('all')).toBe(key('category'))
  })
  test('서버 폴더가 다르면 다른 키', () => expect(key('folder', 5)).not.toBe(key('folder', 6)))
  test('받은편지함과 별표 보기는 다른 키', () => expect(key('all')).not.toBe(key('flagged')))
})
