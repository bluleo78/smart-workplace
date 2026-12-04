// 이슈 「개발」 탭의 표시 라벨·정렬 순수 함수(WP-2341).
//
// GitLab 파이프라인 상태 값(서버가 원문 그대로 저장한다):
//   success → 통과 / failed → 실패
//   created·pending·preparing·waiting_for_resource·scheduled·running → 아직 끝나지 않았으므로 모두 「실행 중」 한 묶음(사용자에게 세부 대기 단계는 의미가 작다)
//   canceled → 취소됨 / skipped → 건너뜀 / manual → 사람이 시작해야 해서 「수동 대기」
//   null → 파이프라인 자체가 없음(칩 없이 muted 글자로 「없음」)
// 모르는 값(GitLab 이 새 상태를 추가해도)은 원문을 그대로 보여 화면이 깨지지 않게 한다.

import type { ActivityOrder } from '../../../lib/activityOrder';
import type { IssueDevelopment } from '../../../types/issueDevelopment';

type MrVariant = 'info' | 'success' | 'secondary';
type PipelineVariant = 'success' | 'destructive' | 'info' | 'secondary';

/** MR 상태 조회표 — 모르는 값은 표에 없으므로 조회 쪽이 원문 + secondary 로 처리한다(닫힘도 secondary). */
const MR_STATES: Record<string, { label: string; variant: MrVariant }> = {
  OPENED: { label: '열림', variant: 'info' },
  MERGED: { label: '머지됨', variant: 'success' },
  CLOSED: { label: '닫힘', variant: 'secondary' },
};

/** 파이프라인 상태 조회표 — 「실행 중」 묶음은 상태마다 같은 항목을 한 번만 펼쳐 넣는다. */
const RUNNING = { label: '실행 중', variant: 'info' } as const;
const PIPELINE_STATUSES: Record<string, { label: string; variant: PipelineVariant }> = {
  success: { label: '통과', variant: 'success' },
  failed: { label: '실패', variant: 'destructive' },
  canceled: { label: '취소됨', variant: 'secondary' },
  skipped: { label: '건너뜀', variant: 'secondary' },
  manual: { label: '수동 대기', variant: 'secondary' },
  ...Object.fromEntries(['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'scheduled'].map((s) => [s, RUNNING])),
};

/** MR 상태 라벨 — 모르는 값은 원문. */
export const mrStateLabel = (state: string): string => MR_STATES[state]?.label ?? state;

/** MR 상태 배지 변형 — 열림 info, 머지됨 success, 그 밖(닫힘 포함)은 secondary. */
export const mrStateBadgeVariant = (state: string): MrVariant => MR_STATES[state]?.variant ?? 'secondary';

/** 파이프라인 상태 라벨 — null 은 「없음」, 모르는 값은 원문. */
export const pipelineLabel = (status: string | null): string => (status === null ? '없음' : (PIPELINE_STATUSES[status]?.label ?? status));

/**
 * 파이프라인 칩 변형 — null(없음)이면 칩 없이 muted 글자로 보이도록 null 을 돌려준다.
 * 모르는 상태는 원문 라벨을 secondary 칩으로 보인다.
 */
export const pipelineBadgeVariant = (status: string | null): PipelineVariant | null =>
  status === null ? null : (PIPELINE_STATUSES[status]?.variant ?? 'secondary');

/**
 * 외부 링크로 써도 되는 주소만 돌려준다 — 서버가 준 주소라도 javascript: 같은 스킴이 새지 않게 http/https 만 통과시킨다.
 * 비었거나 파싱할 수 없거나 다른 스킴이면 null(호출 쪽은 링크 없이 글자만 보인다).
 */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** 커밋 해시 앞 7자(GitLab 짧은 해시 표기). */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * 시각 기준 정렬(새 배열) — oldest 는 오름차순, newest 는 내림차순.
 * 시각은 정렬 전에 항목마다 한 번만 파싱한다. null 이거나 파싱할 수 없는 항목은 어느 순서든 맨 뒤에 두고,
 * 같은 시각은 입력 순서를 유지한다(Array.sort 는 안정 정렬).
 */
export function orderByTime<T>(items: readonly T[], getTime: (item: T) => string | null, order: ActivityOrder): T[] {
  const sign = order === 'newest' ? -1 : 1;
  const keyed = items.map((item) => {
    const t = getTime(item);
    return { item, ms: t === null ? Number.NaN : Date.parse(t) };
  });
  keyed.sort((a, b) => {
    const aBad = Number.isNaN(a.ms);
    const bBad = Number.isNaN(b.ms);
    if (aBad || bBad) return aBad === bBad ? 0 : aBad ? 1 : -1;
    return sign * (a.ms - b.ms);
  });
  return keyed.map((k) => k.item);
}

/** 개발 탭 건수 — MR·브랜치·커밋 목록 길이의 합. */
export function developmentCount(d: IssueDevelopment): number {
  return d.mergeRequests.length + d.branches.length + d.commits.length;
}
