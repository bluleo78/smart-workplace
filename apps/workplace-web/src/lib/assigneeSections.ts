// 담당자·역할 구성원 선택 목록을 「사람」 → 「AI · <그룹>」 → 「AI · 그룹 없음」 구역으로 나누는 순수 판정(WP-2918).
// AI 가 많아지면 평평한 목록에서 고르기 어려워, 관리 설정의 에이전트 그룹(agentGroup)대로 구역을 나눈다.
// 피커마다 원시 컴포넌트(Popover·Radix 메뉴·Select·cmdk·모바일 시트)가 달라 판정만 여기 한 곳에 모은다.

import type { AgentGroup } from '../types/agent';

/** 구역 나누기·검색에 필요한 최소 구성원 모양 — 각 피커의 구성원 타입이 이를 만족하면 된다. */
export interface AssigneeSectionMember {
  userId: number;
  name: string;
  username?: string;
  /** 없으면 사람으로 본다. */
  kind?: 'HUMAN' | 'AGENT';
  /** AI 의 에이전트 그룹(WP-2905/2917) — 없거나 null 이면 「그룹 없음」. */
  agentGroup?: AgentGroup | null;
}

/** 머리말과 그 아래 구성원들. key 는 testid(`assignee-section-<key>`)·React key 로 쓴다. */
export interface AssigneeSection<T> {
  key: string;
  heading: string;
  members: T[];
}

/**
 * 구성원을 구역으로 나눈다. 순서: 사람 → 그룹(sortOrder 오름차순, 같으면 처음 나온 순) → 그룹 없음.
 * 구역 안 순서는 입력 순(서버가 설정 순으로 보낸다). 빈 구역은 만들지 않는다.
 * AI 에 그룹이 하나도 없으면 「AI」 한 구역으로 합친다(「그룹 없음」이라는 말이 무의미하므로).
 */
export function splitAssigneeSections<T extends AssigneeSectionMember>(
  members: readonly T[],
): AssigneeSection<T>[] {
  const humans: T[] = [];
  const ungrouped: T[] = [];
  // 그룹 id → 구역. Map 은 삽입 순을 지키므로 「처음 나온 순」이 곧 안정 정렬의 동률 규칙이 된다.
  const groups = new Map<number, { name: string; sortOrder: number; members: T[] }>();
  for (const m of members) {
    if (m.kind !== 'AGENT') {
      humans.push(m);
    } else if (m.agentGroup) {
      const g = groups.get(m.agentGroup.id);
      if (g) g.members.push(m);
      else
        groups.set(m.agentGroup.id, {
          name: m.agentGroup.name,
          sortOrder: m.agentGroup.sortOrder,
          members: [m],
        });
    } else {
      ungrouped.push(m);
    }
  }

  const sections: AssigneeSection<T>[] = [];
  if (humans.length > 0) sections.push({ key: 'human', heading: '사람', members: humans });
  if (groups.size === 0) {
    if (ungrouped.length > 0) sections.push({ key: 'ai', heading: 'AI', members: ungrouped });
    return sections;
  }
  // Array.prototype.sort 는 안정 정렬이라 sortOrder 가 같으면 Map 삽입 순(처음 나온 순)이 남는다.
  const sortedGroups = [...groups.entries()].sort((a, b) => a[1].sortOrder - b[1].sortOrder);
  for (const [id, g] of sortedGroups) {
    sections.push({ key: `group-${id}`, heading: `AI · ${g.name}`, members: g.members });
  }
  if (ungrouped.length > 0) {
    sections.push({ key: 'ungrouped', heading: 'AI · 그룹 없음', members: ungrouped });
  }
  return sections;
}

/** 검색어가 있는지(공백뿐이면 검색 아님) — 있으면 피커는 머리말 없는 평평한 목록으로 바꾼다. */
export function isAssigneeSearch(query: string): boolean {
  return query.trim() !== '';
}

/**
 * 구성원이 검색어에 맞는지 — 이름·username·그룹명, 대소문자 무시 부분 일치.
 * 세 값을 공백으로 이은 한 줄에 검색어의 낱말이 모두(순서 무관) 들어 있으면 맞다 — 칸마다 따로 맞추면 「김개발 kim」처럼 이름+아이디를 이어 친 검색이 「결과 없음」이 된다.
 * 검색어가 비거나 공백뿐이면 모두 맞는 것으로 본다. 그룹명 검색은 AI 만 해당(사람은 그룹이 없다).
 */
export function matchesAssigneeQuery(member: AssigneeSectionMember, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  const haystack = [member.name, member.username, member.agentGroup?.name]
    .filter((s): s is string => s != null)
    .join(' ')
    .toLowerCase();
  // 공백으로 나눈 낱말이 모두 들어 있으면 맞다 — 「kim 김개발」처럼 순서를 바꿔 쳐도 찾게.
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

/** 구역 머리말(divider 글줄) 공용 클래스 — 피커마다 같은 모양으로 보이게 한 곳에 둔다(WP-2918). */
export const ASSIGNEE_SECTION_HEADING_CLASS = 'px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground';

/** 구역 머리말 testid — 구역 key 로 만든다(`assignee-section-<key>`). */
export function assigneeSectionTestId(key: string): string {
  return `assignee-section-${key}`;
}

/**
 * 검색 여부에 따라 구역을 정한다 — 검색 중이면 머리말 없는 평평한 한 구역(key 'flat'), 아니면 사람 → AI · 그룹 → 그룹 없음으로 나눈다.
 * 검색어에 맞게 거르는 일은 하지 않는다(피커마다 직접 거르거나 cmdk 가 거르므로) — 이미 거른 구성원을 넘긴다.
 */
export function assigneeSectionsForQuery<T extends AssigneeSectionMember>(
  members: readonly T[],
  query: string,
): AssigneeSection<T>[] {
  return isAssigneeSearch(query)
    ? [{ key: 'flat', heading: '', members: [...members] }]
    : splitAssigneeSections(members);
}

/**
 * 프로젝트 구성원 목록에서 userId → 에이전트 그룹을 찾는 함수를 만든다. Map 을 한 번만 만들어 후보마다 `.find` 로 훑지 않는다.
 * 목록에 없거나 그룹이 없으면 null.
 */
export function agentGroupLookup(
  members: readonly { userId: number; agentGroup?: AgentGroup | null }[] | undefined,
): (userId: number) => AgentGroup | null {
  const map = new Map<number, AgentGroup | null>();
  for (const m of members ?? []) {
    // 같은 userId 가 둘이면 먼저 나온 행을 쓴다(`.find` 와 같은 결과).
    if (!map.has(m.userId)) map.set(m.userId, m.agentGroup ?? null);
  }
  return (userId) => map.get(userId) ?? null;
}
