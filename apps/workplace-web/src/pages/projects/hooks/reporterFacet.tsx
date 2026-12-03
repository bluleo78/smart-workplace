// 이슈 필터 바의 「보고자」 facet(WP-2320) — 담당자 facet(assigneeFacet)과 같은 멤버 선택지이되 「미지정」이 없다(보고자는 늘 있다).
// 로그인 사용자가 멤버이면 「나 (이름)」을 맨 위에, 나머지는 멤버 목록 순서로 둔다.

import type { FacetDef } from '@/components/filter';

import type { MemberResponse } from '../../../types/project';
import { memberFacetOptions } from './assigneeFacet';

/**
 * 보고자 facet.
 * @param members 프로젝트 멤버(서버 순서)
 * @param meId 로그인 사용자 id(없으면 「나」 없음)
 */
export function buildReporterFacet(members: readonly MemberResponse[], meId: number | null | undefined): FacetDef {
  const { me, others } = memberFacetOptions(members, meId);
  return { key: 'reporter', label: '보고자', countUnit: '명', options: [...me, ...others] };
}
