// 이니셔티브 화면 테스트 공용 응답 조각(WP-2511) — 담긴 에픽 행 팩토리.
import type { InitiativeEpicRow } from '@/types/issue'

export const epicRow = (over: Partial<InitiativeEpicRow>): InitiativeEpicRow => ({
  key: 'CLA-1', projectKey: 'CLA', number: 1, title: '에픽', status: 'IN_PROGRESS', statusName: '진행 중', statusColor: 'blue',
  startDate: null, dueDate: null, childTotal: 0, childDone: 0, openCount: 0, ...over,
})
