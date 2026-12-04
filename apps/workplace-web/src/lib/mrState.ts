// MR 상태 표기·필터 선택지(WP-2342) — 이슈 「개발」 탭(issueDevelopmentLabels)과 이슈 목록 열·필터가 같은 말·색을 쓰게 한 곳에 둔다.
// lib 에 두는 까닭: 목록 필터 파서(lib/issueFilters)가 알려진 토큰 판정에 쓰는데, pages 의 라벨 모듈을 가져오면 의존이 거꾸로 흐르고 순환이 생긴다.

import type { MrFilterState } from '../types/issueDevelopment';

type MrVariant = 'info' | 'success' | 'secondary';

/** MR 상태 조회표 — 모르는 값은 표에 없으므로 조회 쪽이 원문 + secondary 로 처리한다(닫힘도 secondary). */
const MR_STATES: Record<string, { label: string; variant: MrVariant }> = {
  OPENED: { label: '열림', variant: 'info' },
  MERGED: { label: '머지됨', variant: 'success' },
  CLOSED: { label: '닫힘', variant: 'secondary' },
};

/** MR 상태 라벨 — 모르는 값은 원문. */
export const mrStateLabel = (state: string): string => MR_STATES[state]?.label ?? state;

/** MR 상태 배지 변형 — 열림 info, 머지됨 success, 그 밖(닫힘 포함)은 secondary. */
export const mrStateBadgeVariant = (state: string): MrVariant => MR_STATES[state]?.variant ?? 'secondary';

/** 「MR 없음」 필터 토큰의 라벨 — 응답 값이 아니라 필터에만 있는 선택지. */
export const MR_NONE_LABEL = 'MR 없음';

/** 필터 선택지 — 열림·머지됨·닫힘 뒤에 「MR 없음」. 필터 facet·URL 파서·AI 화면 맥락이 같은 목록을 쓴다. */
export const MR_FILTER_OPTIONS: readonly { value: MrFilterState; label: string }[] = [
  { value: 'OPENED', label: mrStateLabel('OPENED') },
  { value: 'MERGED', label: mrStateLabel('MERGED') },
  { value: 'CLOSED', label: mrStateLabel('CLOSED') },
  { value: 'NONE', label: MR_NONE_LABEL },
];

/** 필터 토큰 → 라벨 조회표(AI 화면 맥락 등). */
export const MR_FILTER_LABEL: Readonly<Record<string, string>> = Object.fromEntries(MR_FILTER_OPTIONS.map((o) => [o.value, o.label]));

/** 알려진 필터 토큰인가 — 대소문자까지 정확히 일치해야 한다(우선순위 토큰과 같은 규칙). */
export const isMrFilterState = (token: string): token is MrFilterState => MR_FILTER_OPTIONS.some((o) => o.value === token);
