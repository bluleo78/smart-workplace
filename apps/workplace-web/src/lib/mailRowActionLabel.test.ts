import { expect, test } from 'vitest'

import { mailRowActionLabel, mailRowContext } from './mailRowActionLabel'

// WP-3162 행 액션 단추 이름 = 동작 + 행 맥락(보낸 사람·제목).
test('동작어 뒤에 보낸 사람과 제목을 붙인다', () => {
  expect(mailRowActionLabel('보관', mailRowContext('김철수', '회의 안내'))).toBe('보관: 김철수 회의 안내')
})

test('보낸 사람 폴백 글도 그대로 맥락이 된다', () => {
  expect(mailRowActionLabel('별표', mailRowContext('(보낸사람 없음)', '제목'))).toBe('별표: (보낸사람 없음) 제목')
})
