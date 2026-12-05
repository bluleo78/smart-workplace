// 저장 뷰 여는 주소 — 사이드바 고정 뷰 링크와 같은 결과인지 본다(WP-2319).
import { describe, expect, test } from 'vitest'

import { savedViewOpenPath } from './savedViewPath'

describe('savedViewOpenPath', () => {
  test('프로젝트 뷰는 프로젝트 이슈 목록 주소(group 기본 none 명시)', () => {
    expect(savedViewOpenPath({ projectKey: 'CLA', query: 'priority=HIGH' })).toBe(
      '/projects/CLA/issues?priority=HIGH&group=none',
    )
  })

  test('모든 이슈 뷰는 /issues 에 쿼리를 그대로 붙인다', () => {
    expect(savedViewOpenPath({ projectKey: null, query: 'project=CLA' })).toBe('/issues?project=CLA')
  })

  test('빈 쿼리의 모든 이슈 뷰는 /issues', () => {
    expect(savedViewOpenPath({ projectKey: null, query: '' })).toBe('/issues')
  })
})
