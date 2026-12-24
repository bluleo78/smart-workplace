// 게시글 작성자·작성일(WP-3446)의 순수 함수 — KST 칸 값 변환과 작성일 오류 문구.
import { describe, expect, test } from 'vitest'

import { createdAtError, fromKstInput, toKstInput } from './boardAuthorship'
import { INCOMPLETE_DATE_MESSAGE } from './dateInput'

describe('KST 변환', () => {
  test('저장된 시각은 브라우저 시간대와 무관하게 KST 칸 값이 된다', () => {
    expect(toKstInput('2026-12-31T15:30:45Z')).toBe('2027-01-01T00:30')
    expect(toKstInput('2024-03-04T09:30:00+09:00')).toBe('2024-03-04T09:30')
  })

  test('칸 값은 +09:00 을 붙여 보낸다', () => {
    expect(fromKstInput('2024-03-04T09:30')).toBe('2024-03-04T09:30:00+09:00')
  })
})

describe('createdAtError', () => {
  const now = new Date('2026-12-24T12:00:30+09:00')
  const saved = '2026-12-22T12:00'

  test('덜 넣으면 새 글은 공용 안내, 수정은 비울 수 없다는 안내', () => {
    expect(createdAtError('', '', now, true)).toBe(INCOMPLETE_DATE_MESSAGE)
    expect(createdAtError('', saved, now, true)).toBe('작성일을 끝까지 입력해 주세요')
  })

  test('기준값과 같으면 오류가 없다', () => {
    expect(createdAtError('', '', now, false)).toBeNull()
    expect(createdAtError(saved, saved, now, false)).toBeNull()
  })

  test('수정에서는 비울 수 없다', () => {
    expect(createdAtError('', saved, now, false)).toBe('작성일을 입력해 주세요')
  })

  test('1970년 1월 1일 0시(KST)는 통과하고 그 전은 거절한다', () => {
    const tooEarly = '작성일은 1970년 1월 1일 이후여야 합니다'
    expect(createdAtError('1970-01-01T00:00', '', now, false)).toBeNull()
    expect(createdAtError('1969-12-31T23:59', '', now, false)).toBe(tooEarly)
    // 연도 칸에 24 를 넣으면 0024 년으로 온다.
    expect(createdAtError('0024-03-04T09:30', saved, now, false)).toBe(tooEarly)
  })

  test('지금과 같은 분은 통과하고 1분 뒤는 거절한다', () => {
    expect(createdAtError('2026-12-24T12:00', '', now, false)).toBeNull()
    expect(createdAtError('2026-12-24T12:01', '', now, false)).toBe('작성일은 지금보다 앞이어야 합니다')
    expect(createdAtError('2026-12-24T12:01', saved, now, false)).toBe('작성일은 지금보다 앞이어야 합니다')
  })
})
