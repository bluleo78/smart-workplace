// 담당자 후보(WP-487) — 비활성화(전역 비활성·워크스페이스 정지)된 구성원은 고를 수 없으므로 후보에서 뺀다(서버도 새 지정을 400 으로 거부).
// 다만 이미 담당 중인 비활성 구성원은 남겨 「비활성」 표시와 함께 해제할 수 있게 한다(keepIds).
// WP-2639 — 개인 프로젝트에서 서버가 허용 밖 AI(일반 AI·남의 개인 비서)에 내리는 assignable=false 도 같은 방식으로 뺀다.

import { isInactiveUser } from './userStatus';

/** 후보 판정에 필요한 멤버 모양 — 프로젝트 멤버 응답의 active 는 이 워크스페이스 기준(정지 포함). 없으면 활성으로 본다. */
export interface AssigneeCandidateLike {
  userId: number;
  active?: boolean;
  /** 담당으로 지정할 수 있는가(WP-2639) — 서버 판정이 단일 원본이다. false 면 새로 지정할 수 없다. 없으면 지정 가능으로 본다. */
  assignable?: boolean;
}

/**
 * 담당자 후보 — 활성이고 지정 가능한 구성원. 순서는 그대로. 로딩 중(undefined)이면 빈 목록.
 * 비활성이거나 assignable=false 여도 keepIds(이미 담당인 사람)에 들면 남긴다 — 서버는 새 지정만 막으므로 기존 담당은 칩으로 보이고 뺄 수 있어야 한다.
 */
export function assigneeCandidates<T extends AssigneeCandidateLike>(
  members: readonly T[] | undefined,
  keepIds: readonly number[] = [],
): T[] {
  return (members ?? []).filter((m) => (!isInactiveUser(m) && m.assignable !== false) || keepIds.includes(m.userId));
}
