// 홈 대시보드 편집의 「저장하지 않은 변경」 순수 판정(WP-2452) — 이탈 확인을 켤지 정하는 hasUnsavedEdit 를 본다.
// 편집 중이 아니면 언제나 false, 편집 중이면 시작 레이아웃과 견주되 저장하면 같은 값(없는 키·false·null·'')은 같게 본다.
// 실제 편집 훅·beforeunload 연결은 DashboardEditDraftContext.test.tsx 가 지킨다.
import { expect, test } from 'vitest'

import type { DashboardWidgetConfig } from '@/types/dashboard'

import { hasUnsavedEdit } from './editDraftDiff'

const saved: DashboardWidgetConfig[] = [
  { id: 'mail', type: 'unread-mail', count: 5, hidden: false },
  { id: 'tasks', type: 'my-tasks', count: 5, hidden: false },
]

test('hasUnsavedEdit — 편집 중이 아니면 초안이 달라도 false, 편집 중이면 시작 레이아웃과 견준다', () => {
  const base = { draft: [saved[0]], startDraft: saved }
  expect(hasUnsavedEdit({ ...base, editDevice: null })).toBe(false)
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop' })).toBe(true)
  expect(hasUnsavedEdit({ ...base, editDevice: 'desktop', draft: saved.map((w) => ({ ...w })) })).toBe(false)
})

test('hasUnsavedEdit — 없는 키·false·null·\'\' 처럼 저장하면 같은 값은 같게 보고, 실제로 바뀐 값은 다르게 본다', () => {
  const base = { startDraft: saved, editDevice: 'desktop' as const }
  const loose = saved.map((w) => ({ ...w, chromeless: false, label: '', collapsed: null }))
  expect(hasUnsavedEdit({ ...base, draft: loose })).toBe(false)
  expect(hasUnsavedEdit({ ...base, draft: saved.map((w) => ({ ...w, label: '내 메일' })) })).toBe(true)
})
