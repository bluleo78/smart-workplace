// 이슈 단건 조회 + 수정 mutation 훅.

import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';

import { issuesApi } from '../../api/issues';
import { handleApiError, isVersionConflictError } from '../../lib/api-error';
import type { IssueDetailResponse, UpdateIssueRequest } from '../../types/issue';
import { issueKeyStatusKeys } from './issueKeyStatusKeys';
import { cycleProgressKey } from './useCycles';
import { issueKeys } from './useIssues';
import { projectOverviewKey } from './useProjectOverview';
import { refreshStatusesIfGone } from './useProjectStatuses';

/**
 * 이슈 상세 조회 정의(키 + 조회 함수) — useIssue 와 첫 진입 미리 요청(useInitialIssuePrefetch, WP-2074)이 같은 정의를 써서
 * 캐시 키·응답 모양이 어긋나지 않게 한다.
 */
export function issueDetailQuery(projectKey: string, number: number) {
  return queryOptions({
    queryKey: issueKeys.detail(projectKey, number),
    queryFn: () => issuesApi.get(projectKey, number).then(r => r.data),
  });
}

/**
 * 이 수정이 사이클 집계(완료 수·담은 양·쓴·남은 합)를 바꿀 수 있는가(WP-2308) — 상태(status·statusId)·예상·남은 시간(값 지정·비우기)을
 * 건드린 요청만 true. 제목·본문·우선순위 등만 바꾼 저장은 집계가 그대로라 다시 받지 않는다.
 */
function affectsCycleProgress(req: UpdateIssueRequest): boolean {
  return (
    req.status !== undefined ||
    req.statusId !== undefined ||
    req.estimateMinutes !== undefined ||
    req.remainingMinutes !== undefined ||
    req.clearEstimate !== undefined ||
    req.clearRemaining !== undefined
  );
}

/**
 * 이 이슈의 부모 상세 캐시를 무효화한다(WP-2307) — 자식의 시간(예상·남은·작업 기록)을 바꾼 뒤 부르는 곳(수정·작업 기록 훅)이 함께 쓴다.
 */
export function invalidateParentDetail(qc: QueryClient, projectKey: string, number: number) {
  const parentKey = parentDetailKey(qc, projectKey, number);
  if (parentKey) qc.invalidateQueries({ queryKey: parentKey });
}

/**
 * 캐시된 이 이슈 상세에서 부모 이슈 상세 키를 찾는다(WP-2307) — 부모 상세의 「하위 포함」 시간 합계(timeRollup)는 자식의
 * 예상·남은·작업 기록으로 바뀌므로, 자식을 바꾼 뒤 부모 상세도 무효화해 합계가 낡지 않게 한다.
 * 상세를 캐시에 받은 적 없거나, 부모가 없거나, 볼 수 없는 부모(hidden)면 null.
 */
export function parentDetailKey(qc: QueryClient, projectKey: string, number: number) {
  const parent = qc.getQueryData<IssueDetailResponse>(issueKeys.detail(projectKey, number))?.summary.parent;
  if (!parent || parent.hidden || !parent.number) return null;
  // 에픽 부모는 다른 프로젝트일 수 있다 — 키가 없으면(같은 프로젝트·구 응답) 자식의 프로젝트 키로 본다.
  return issueKeys.detail(parent.projectKey ?? projectKey, parent.number);
}

export function useIssue(projectKey: string, number: number) {
  return useQuery({
    ...issueDetailQuery(projectKey, number),
    enabled: !!projectKey && Number.isFinite(number),
  });
}

/**
 * options.quietConflict — true 면 409(버전 충돌) 토스트만 끈다(WP-2095). 충돌을 useVersionedPatch 가 판정해 안내하는 화면용 —
 * 자동 재저장 때 거짓 토스트가 뜨지 않게. 무효화·다른 409 코드(STATUS_DELETED 등) 처리는 그대로다.
 */
export function useUpdateIssue(projectKey: string, number: number, options?: { quietConflict?: boolean }) {
  const qc = useQueryClient();
  const detailKey = issueKeys.detail(projectKey, number);
  return useMutation({
    mutationFn: (data: UpdateIssueRequest) => {
      // 호출자가 version 을 주지 않으면 지금 보고 있는 상세 캐시의 version 을 싣는다 — 상세를 본 적 없는 화면은 검사 없이 저장된다.
      const version = data.version ?? qc.getQueryData<IssueDetailResponse>(detailKey)?.summary.version;
      return issuesApi.update(projectKey, number, { ...data, version }).then(r => r.data);
    },
    onSuccess: (updated, variables) => {
      // 응답의 새 version 을 곧바로 상세 캐시에 반영한다 — 다음 저장이 리페치를 기다리지 않고 최신 version 을 쓰게.
      // (나머지 필드는 아래 무효화 리페치가 맞춘다.)
      const version = updated?.summary?.version;
      if (version !== undefined) {
        qc.setQueryData<IssueDetailResponse>(detailKey, (old) =>
          old ? { ...old, summary: { ...old.summary, version } } : old,
        );
      }
      // 단건 캐시 무효화
      qc.invalidateQueries({ queryKey: detailKey });
      // 부모 상세의 「하위 포함」 시간 합계도 이 이슈의 예상·남은에 따라 바뀐다(WP-2307).
      invalidateParentDetail(qc, projectKey, number);
      // 사이클 집계(완료 수·담은 양·남은 합)는 상태·예상·남은 시간이 바뀔 때만 달라진다 — 제목·본문 등만 바꾼 저장은 다시 받지 않는다(WP-2308).
      if (affectsCycleProgress(variables)) {
        qc.invalidateQueries({ queryKey: cycleProgressKey(projectKey) });
      }
      // 검색/목록 캐시 무효화 — 실제 목록·보드가 사용하는 issueKeys.search 키를 무효화한다 (#175).
      qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
      // 홈 합성 위젯의 마감 마커(useMyIssueDues, ['my-issue-dues', from, to])도 무효화 —
      // 마감일 변경이 홈 "오늘 마감" 카운트·주의 항목에 즉시 반영되도록 prefix 로 모든 날짜범위를 무효화한다.
      qc.invalidateQueries({ queryKey: ['my-issue-dues'] });
      // 본문 이슈 키 링크의 상태(삭선) 캐시도 — 완료·취소로 바뀌면 바로 따라가게 한다(WP-2102).
      // 그 이슈 키 하나만 — 같은 프로젝트의 다른 키 캐시는 건드리지 않는다.
      qc.invalidateQueries({ queryKey: issueKeyStatusKeys.key(projectKey, number) });
      // 상태·닫기·다시 열기는 개요의 열린 이슈 수·활동을 바꾸므로 개요도 무효화한다(WP-1652).
      qc.invalidateQueries({ queryKey: projectOverviewKey(projectKey) });
    },
    onError: (error) => {
      // 실패 안내는 훅이 한 번 띄운다 — 개인 작업 패널처럼 mutate 만 부르는 호출부도 실패를 알 수 있게.
      if (!(options?.quietConflict && isVersionConflictError(error))) handleApiError(error, '변경에 실패했습니다');
      // 고른 상태가 삭제돼 없으면(WP-936) 상태 목록만 다시 받고 끝낸다 — 409 STATUS_DELETED 도 버전 충돌이 아니라 이슈는 그대로다.
      if (refreshStatusesIfGone(qc, projectKey, error)) return;
      // #611 다른 편집이 먼저 반영됨(409) — 최신 이슈를 다시 불러와 화면과 version 을 맞춘다. 상세를 보고 있지 않은 화면(개인 체크리스트
      // 행 등)에서도 캐시의 옛 version 이 남아 409 가 반복되지 않도록 비활성 캐시까지 다시 불러오고(refetchType: 'all') 목록도 갱신한다.
      if (isAxiosError(error) && error.response?.status === 409) {
        qc.invalidateQueries({ queryKey: detailKey, refetchType: 'all' });
        qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
      }
    },
  });
}

// NOTE: useDeleteIssue 는 useIssues.ts 의 버전이 실제로 사용된다.
// 여기서 정의된 버전은 미사용 코드였으므로 제거 (#175).

// 이슈 AI 현황 요약 생성/재생성 mutation.
// 성공 시 이슈 상세 캐시를 무효화해 카드가 최신 summary 를 즉시 반영한다.
export function useGenerateAiSummary(projectKey: string, number: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => issuesApi.generateAiSummary(projectKey, number).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: issueKeys.detail(projectKey, number) }),
    onError: (e) => handleApiError(e, 'AI 요약 생성에 실패했습니다'),
  })
}
