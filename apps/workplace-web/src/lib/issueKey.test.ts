// 이슈 주소의 번호 자리(:number) 해석 — GitLab 외부 이슈 트래커 링크(…/issues/WP-12)가 이슈 키로 열리게 한다.
import { expect, test } from 'vitest'

import { parseIssueNumberParam } from './issueKey'

test('번호만 있으면 그 숫자를 돌려준다(기존 주소 그대로)', () => {
  expect(parseIssueNumberParam('WP', '12')).toBe(12)
})

test('「프로젝트 키-번호」면 번호를 돌려준다', () => {
  expect(parseIssueNumberParam('WP', 'WP-12')).toBe(12)
})

test('키의 대소문자는 가린다', () => {
  expect(parseIssueNumberParam('WP', 'wp-12')).toBe(12)
  expect(parseIssueNumberParam('wp', 'WP-12')).toBe(12)
})

test('주소의 프로젝트 키와 다른 접두는 읽지 않는다', () => {
  expect(parseIssueNumberParam('WP', 'HR-12')).toBeNaN()
})

test('숫자로 읽히지 않으면 NaN 이다', () => {
  expect(parseIssueNumberParam('WP', 'abc')).toBeNaN()
  expect(parseIssueNumberParam('WP', '12abc')).toBeNaN()
  expect(parseIssueNumberParam('WP', 'WP-12abc')).toBeNaN()
  expect(parseIssueNumberParam('WP', 'WP-')).toBeNaN()
  expect(parseIssueNumberParam('WP', '')).toBeNaN()
})

test('0·음수·소수는 번호로 받지 않는다(1 이상의 정수만)', () => {
  expect(parseIssueNumberParam('WP', 'WP-0')).toBeNaN()
  expect(parseIssueNumberParam('WP', '0')).toBeNaN()
  expect(parseIssueNumberParam('WP', '-3')).toBeNaN()
  expect(parseIssueNumberParam('WP', '1.5')).toBeNaN()
})
