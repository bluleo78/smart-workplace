// 모바일 이슈 속성 시트 공용 옵션 파생(WP-196) — 상세 칩(IssueMobilePropertyChips)과 생성 칩(CreateIssueChips)이 공유한다.
import type { ReactNode } from 'react';

import type { PickerOption } from '@/components/mobile/MobilePickerSheet';

import { AgentBadge } from '../../../../components/users/AgentBadge';
import { AgentGroupTag } from '../../../../components/users/AgentGroupTag';
import { assigneeCandidates } from '../../../../lib/assigneeCandidates'
import { type AssigneeSectionMember, splitAssigneeSections } from '../../../../lib/assigneeSections';
import { displayNameWithStatus } from '../../../../lib/userStatus';

/**
 * 담당자 후보를 사람 → AI · 그룹 → AI · 그룹 없음 순으로 펴서 시트 옵션으로 만든다(WP-2918).
 * 구역은 옵션의 group(머리 한 줄)으로 표현한다 — 시트가 머리를 그린다. 검색 중에는 시트가 머리를 걷으므로,
 * 그때 AI 행이 알아보이도록 searchHint 에 AI 배지 + 그룹 꼬리표(+ trailing)를 담고 searchText 에 username·그룹명을 담는다.
 * 검색이 없을 때(구역 안)는 AI 배지·꼬리표를 달지 않는다 — hint 는 trailing(비활성·담당 중 표시 등) 뿐.
 * 사용처마다 다른 줄 모양(아이콘·이름·끝 표시)은 build 가 돌려준다.
 */
export function sectionedMemberOptions<T extends AssigneeSectionMember>(
  candidates: readonly T[],
  build: (m: T) => { label: string; icon?: ReactNode; trailing?: ReactNode },
): PickerOption[] {
  return splitAssigneeSections(candidates).flatMap((section) =>
    section.members.map((m) => {
      const { label, icon, trailing } = build(m);
      return {
        value: String(m.userId),
        label,
        icon,
        group: section.heading,
        // 구역 키 — 머리 글자가 같은 다른 구역(그룹명이 「그룹 없음」인 그룹 vs 그룹 없는 AI)을 시트가 합치지 않게 한다.
        groupKey: section.key,
        hint: trailing,
        // 빈 조각은 빼고 공백 하나로 잇는다 — 끝 공백이 남지 않게.
        searchText: [m.username, m.agentGroup?.name].filter(Boolean).join(' '),
        searchHint:
          m.kind === 'AGENT' || trailing ? (
            // 배지·꼬리표 사이에 간격을 두고, 긴 그룹명은 꼬리표가 줄어들게(truncate) 해 이름 칸이 좁아지지 않게 한다.
            <span className="inline-flex min-w-0 items-center gap-1">
              {m.kind === 'AGENT' && <AgentBadge size="xs" />}
              {m.agentGroup && <AgentGroupTag name={m.agentGroup.name} className="max-w-[8rem]" />}
              {trailing}
            </span>
          ) : undefined,
      };
    }),
  );
}

/**
 * 프로젝트 멤버 → 담당자 시트 옵션(value=userId 문자열). 로딩 중(undefined)이면 빈 목록.
 * 비활성·지정 불가(assignable=false, WP-2639) 구성원은 빼고, 이미 담당 중(keepIds)이면 「(비활성)」을 붙여 남긴다 — 해제할 수 있게(WP-487).
 * 거른 뒤 사람 → AI · 그룹 → AI · 그룹 없음 구역 순서로 편다(WP-2918, sectionedMemberOptions).
 */
export function memberOptions(
  members: (AssigneeSectionMember & { name: string; active?: boolean; assignable?: boolean })[] | undefined,
  keepIds: readonly number[] = [],
): PickerOption[] {
  return sectionedMemberOptions(assigneeCandidates(members, keepIds), (m) => ({ label: displayNameWithStatus(m) }));
}
