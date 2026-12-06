// 홈 대시보드 편집 — 저장하지 않은 변경 판정(WP-2452). 편집 초안 저장소(DashboardEditDraftContext — AppLayout 이 늘 불러온다)가
// 쓰므로 위젯 등록부·편집 훅을 import 하지 않는다(첫 화면 번들에 홈 위젯 코드가 실리지 않게).
import type { DashboardWidgetConfig } from '@/types/dashboard'

import type { DashboardEditDraftState } from './DashboardEditDraftContext'
import { jsonEqual } from './jsonEqual'

/**
 * 비교용으로 위젯 하나를 정규화한다 — 선택 키는 「없음·false·null·빈 문자열」을 같은 값으로 맞춘다.
 * 저장본에는 chromeless·label·collapsed 가 없을 수 있는데 편집 액션은 false·null 을 채워 넣어(테두리 토글 두 번 등)
 * 그대로 견주면 바꾼 것이 없는데도 미저장으로 본다. 카탈로그 기본 파라미터 병합은 위젯 등록부가 필요해 여기서 하지 않는다.
 * DashboardWidgetConfig 에 선택 키를 더하면 여기도 함께 본다.
 */
function comparable(w: DashboardWidgetConfig): DashboardWidgetConfig {
  return { ...w, chromeless: !!w.chromeless, label: w.label || null, collapsed: w.collapsed || null }
}

/**
 * 저장하지 않은 편집이 있는가 — 편집 중이고 초안이 편집 시작 때 레이아웃과 다를 때.
 * undo 스택(상한 MAX_UNDO 로 앞이 잘린다)이 아니라 시작 레이아웃과 견주어, 긴 편집 뒤에도 판정이 어긋나지 않는다.
 * 바꿨다가 되돌려 시작과 같아지면 확인을 띄우지 않는다.
 */
export function hasUnsavedEdit({ editDevice, draft, startDraft }: Pick<DashboardEditDraftState, 'editDevice' | 'draft' | 'startDraft'>): boolean {
  return editDevice !== null && !jsonEqual(draft.map(comparable), startDraft.map(comparable))
}
