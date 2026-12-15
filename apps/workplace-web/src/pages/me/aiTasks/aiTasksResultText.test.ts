// WP-2877: AI 위임 작업 결과 안내 문구 — 순수 함수 판정.
import { describe, expect, test } from 'vitest'

import { aiAgentsResultText, aiIssuesResultText } from './aiTasksResultText'

describe('AI 위임 작업 결과 안내 문구', () => {
  test('이슈별은 칩 라벨과 건수를 읽는다(0건·천 단위 포함)', () => {
    expect(aiIssuesResultText(null, 12)).toBe('이슈별 · 미완료 12건')
    expect(aiIssuesResultText('차단됨', 0)).toBe('이슈별 · 차단됨 0건')
    expect(aiIssuesResultText('차단됨', 1234)).toBe('이슈별 · 차단됨 1,234건')
  })

  test('AI별은 상태 라벨(없으면 전체)과 명수를 읽는다', () => {
    expect(aiAgentsResultText(null, 5)).toBe('AI별 · 전체 5명')
    expect(aiAgentsResultText('작업 중', 2)).toBe('AI별 · 작업 중 2명')
  })
})
