// issue_list 카탈로그 정의 — 저장한 뷰 설정 필드와 deepLink 분기(WP-2319).
import { expect, test } from 'vitest'

import { allCatalogWidgets } from './catalogRegistry'

const issueList = allCatalogWidgets().find((w) => w.type === 'issue_list')!

test('저장한 뷰를 고르면 deepLink 는 /saved-views/<id>', () => {
  expect(issueList.deepLink({ savedViewId: 7 })).toBe('/saved-views/7')
  expect(issueList.deepLink({ savedViewId: '7' })).toBe('/saved-views/7')
})

test('뷰를 고르지 않았거나 잘못된 id 면 기존 deepLink 그대로', () => {
  expect(issueList.deepLink({ assignee: 'me' })).toBe('/me/tasks/assigned')
  expect(issueList.deepLink({ assignee: 'all' })).toBe('/projects')
  expect(issueList.deepLink({ assignee: 'me', savedViewId: null })).toBe('/me/tasks/assigned')
  expect(issueList.deepLink({ assignee: 'me', savedViewId: 0 })).toBe('/me/tasks/assigned')
  expect(issueList.deepLink({ assignee: 'me', savedViewId: 'abc' })).toBe('/me/tasks/assigned')
})

test('issue_list 에 저장한 뷰 필드가 있다', () => {
  expect(issueList.fields.find((f) => f.key === 'savedViewId')).toEqual({ key: 'savedViewId', label: '저장한 뷰', kind: 'savedView' })
})
