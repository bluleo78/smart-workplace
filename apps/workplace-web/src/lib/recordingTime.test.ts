// 녹음 시각 표기 순수 함수 테스트(WP-3232).
import { describe, expect, test } from 'vitest'

import { formatAudioDeleteDate, formatPlaybackTime, formatRecordingDate, fromDatetimeLocalValue, toDatetimeLocalValue } from './recordingTime'

describe('formatPlaybackTime', () => {
  test('1시간 미만은 분:초', () => {
    expect(formatPlaybackTime(1122000)).toBe('18:42')
    expect(formatPlaybackTime(0)).toBe('0:00')
  })
  test('1시간 이상은 시:분:초', () => {
    expect(formatPlaybackTime(3723000)).toBe('1:02:03')
  })
  test('초는 내림한다', () => {
    expect(formatPlaybackTime(59999)).toBe('0:59')
  })
  test('음수·NaN 은 0:00', () => {
    expect(formatPlaybackTime(-5)).toBe('0:00')
    expect(formatPlaybackTime(Number.NaN)).toBe('0:00')
  })
})

describe('날짜 표기', () => {
  test('소리 삭제 예정일은 월 일 소리 삭제', () => {
    expect(formatAudioDeleteDate('2027-03-22T05:00:00Z')).toBe('3월 22일 소리 삭제')
  })
  test('녹음 시각은 로컬 시각으로 월 일 시:분', () => {
    // 로컬 시각 기준으로 만든 값이라 시간대와 무관하게 같은 글자가 나온다.
    const local = new Date(2026, 11, 22, 14, 0).toISOString()
    expect(formatRecordingDate(local)).toBe('12월 22일 14:00')
  })
  test('무효한 값은 하이픈', () => {
    expect(formatRecordingDate('')).toBe('-')
    expect(formatAudioDeleteDate('')).toBe('-')
  })
  test('datetime-local 값과 ISO 가 서로 돌아온다', () => {
    const local = new Date(2026, 11, 22, 9, 5).toISOString()
    expect(toDatetimeLocalValue(local)).toBe('2026-12-22T09:05')
    expect(fromDatetimeLocalValue('2026-12-22T09:05')).toBe(local)
    expect(fromDatetimeLocalValue('')).toBeNull()
  })
})
