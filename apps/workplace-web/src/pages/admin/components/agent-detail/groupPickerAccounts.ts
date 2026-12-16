// 계정 고르기 창(AgentAccountPicker)의 그룹 나누기(WP-2905) — 순수 함수라 화면 없이 지킨다.
// 「계정」 탭과 같은 그룹 순서로 소제목을 달되, 이 방식에 맞아 고를 수 있는 계정만 받는다(거르는 일은 부르는 쪽).

import { UNGROUPED_NAME } from '@/components/sortable/groupedRows';
import type { AgentAccountGroup, AgentAccountResponse } from '@/types/agentAccount';

/** 고르는 창의 한 구간 — name 이 null 이면 소제목 없이 그린다. groupId null 은 「그룹 없음」. */
export interface PickerSection {
  groupId: number | null;
  name: string | null;
  accounts: AgentAccountResponse[];
}

/**
 * 계정을 그룹 순서(groups 의 순서 그대로)로 묶는다 — 비지 않은 구간만, 「그룹 없음」은 비지 않을 때 맨 끝.
 * 그룹이 하나도 없으면 소제목 없는 한 구간(옛 평평한 목록 그대로). 구간 안 순서는 받은 순서(서버가 정한 계정 순서)를 지킨다.
 * 그룹 목록에 없는 groupId(다른 관리자가 막 만든 그룹 등)는 「그룹 없음」으로 본다 — 계정이 목록에서 사라지지 않게.
 */
export function groupPickerAccounts(accounts: AgentAccountResponse[], groups: AgentAccountGroup[]): PickerSection[] {
  if (groups.length === 0) return [{ groupId: null, name: null, accounts }];
  const known = new Set(groups.map((g) => g.id));
  const sections: PickerSection[] = groups
    .map((g) => ({ groupId: g.id as number | null, name: g.name as string | null, accounts: accounts.filter((a) => a.groupId === g.id) }))
    .filter((s) => s.accounts.length > 0);
  const ungrouped = accounts.filter((a) => a.groupId == null || !known.has(a.groupId));
  if (ungrouped.length > 0) sections.push({ groupId: null, name: UNGROUPED_NAME, accounts: ungrouped });
  return sections;
}
