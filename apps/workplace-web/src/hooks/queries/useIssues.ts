// 이슈 생성 mutation + 캐시 키 헬퍼.
// 검색/목록 조회는 useIssueSearch (cursor 기반 무한 스크롤) 에서 담당한다.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { issuesApi } from '../../api/issues';
import { handleApiError, isConflictError } from '../../lib/api-error';
import type { CreateIssueRequest, IssueDetailResponse } from '../../types/issue';
import { invalidateParentDetail } from './parentDetailInvalidation';
import { issueReporterKeys } from './useIssueReporterOptions';
import { projectOverviewKey } from './useProjectOverview';
import { refreshStatusesIfGone } from './useProjectStatuses';

export const issueKeys = {
  all: ['issues'] as const,
  search: (projectKey: string) => ['issues', 'search', projectKey] as const,
  /** 한 프로젝트의 모든 이슈 상세 접두사 — 프로젝트 단위로 상세를 무효화할 때. */
  details: (projectKey: string) => [...issueKeys.all, projectKey, 'detail'] as const,
  detail: (projectKey: string, number: number) =>
    [...issueKeys.details(projectKey), number] as const,
  // 이슈 하나의 하위 목록 접두사(WP-1039) — search 접두 아래라 프로젝트 검색 무효화에 함께 갱신된다. 화면은 에픽/하위 태스크 구분을 덧붙인다.
  children: (projectKey: string, number: number) => [...issueKeys.search(projectKey), 'children', number] as const,
  // 이니셔티브 요약·미완료 이슈(WP-2511) — search 접두 아래라 프로젝트 검색 무효화에 함께 갱신된다.
  initiativeSummary: (projectKey: string, number: number) =>
    [...issueKeys.search(projectKey), 'initiative-summary', number] as const,
  initiativeOpenIssues: (projectKey: string, number: number) =>
    [...issueKeys.search(projectKey), 'initiative-open', number] as const,
  // 코멘트 하나의 반응자 목록 접두사(WP-504) — useReactors 가 이모지를 덧붙인다. 토글·SSE 가 이 접두사로 무효화.
  commentReactors: (commentId: number) => [...issueKeys.all, 'comment-reactors', commentId] as const,
};

/**
 * 이니셔티브 요약·미완료 이슈 쿼리 키인지(WP-2511) — 키가 search(프로젝트) 접두 뒤에 'initiative-…' 이름 칸이 오는 꼴이라
 * 그 칸 위치를 search 접두 길이로 구한다(숫자 인덱스를 박지 않으려고). 프로젝트와 무관하게 모든 이니셔티브를 가릴 때 쓴다.
 */
export function isInitiativeQueryKey(key: readonly unknown[]): boolean {
  const name = key[issueKeys.search('').length];
  return name === 'initiative-summary' || name === 'initiative-open';
}

/** 이니셔티브 이슈 상세 캐시인지(WP-2511) — 키가 issueKeys.detail 꼴이고 받아 둔 상세의 유형이 INITIATIVE 다. */
export function isInitiativeDetailQuery(key: readonly unknown[], data: unknown): boolean {
  const prefix = issueKeys.details('');
  const isDetailKey = key.length === prefix.length + 1 && key[0] === prefix[0] && key[2] === prefix[2];
  return isDetailKey && (data as IssueDetailResponse | undefined)?.summary?.type?.name === 'INITIATIVE';
}

export function useCreateIssue(projectKey: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateIssueRequest) =>
      issuesApi.create(projectKey, data).then((r) => r.data),
    onSuccess: (created) => {
      // 하위로 만들면 부모 상세의 「하위 포함」 합계(하위 수·값)가 바뀐다(WP-2307) — 응답의 부모로 찾는다.
      if (created) invalidateParentDetail(qc, projectKey, created.number, [created.parent]);
      qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
      // 새 이슈의 보고자(본인·AI)가 보고자 필터 후보에 바로 나오게 한다(WP-2493).
      qc.invalidateQueries({ queryKey: issueReporterKeys.all(projectKey) });
      // 개요 화면에 머문 채 만들어도 열린 이슈 수·활동이 바로 바뀌게 개요도 무효화한다(WP-1652).
      qc.invalidateQueries({ queryKey: projectOverviewKey(projectKey) });
    },
    // 처음 상태가 삭제돼 없으면(WP-936) 상태 목록을 다시 받는다 — 실패 토스트는 호출부(생성 폼)가 서버 문구로 띄운다.
    onError: (e) => {
      refreshStatusesIfGone(qc, projectKey, e);
    },
  });
}

// 끊긴 AI 작업 기록 정리(WP-2690) — 성공·409(방금 새 보고가 와서 정리 안 됨)·404(이미 정리됐거나 사라짐) 모두 칸이 낡았으니
// 상세·AI 위임 작업 목록·프로젝트 이슈 목록을 다시 받는다. 409 는 안내 토스트, 그 밖의 실패(404 포함)는 서버 문구의 일반 오류 토스트.
export function useCancelAgentWork(projectKey: string, number: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workerId: number) => issuesApi.cancelAgentWork(projectKey, number, workerId).then((r) => r.data),
    onError: (e) => {
      if (isConflictError(e)) toast.error('방금 새 보고가 와서 정리하지 않았습니다');
      else handleApiError(e, '작업 기록을 정리하지 못했습니다');
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.detail(projectKey, number) });
      qc.invalidateQueries({ queryKey: ['ai-tasks'] });
      // 프로젝트 이슈 목록 행의 「AI 진행」·정리 가능 표시도 낡았다(WP-2834).
      qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
    },
  });
}

// 이슈 soft-delete. 부모면 자식 SUBTASK 도 cascade (백엔드 처리).
// 권한: reporter 또는 OWNER. 성공 시 호출자가 라우팅 처리.
// messages 로 토스트 문구를 바꿀 수 있다(개인 작업은 「작업」 용어) — 생략하면 팀 이슈의 기존 문구(WP-2036).
export function useDeleteIssue(
  projectKey: string,
  number: number,
  messages?: { success?: string; error?: string },
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => issuesApi.remove(projectKey, number).then((r) => r.data),
    onSuccess: () => {
      // 부모 상세의 「하위 포함」 합계에서 빠진다(WP-2307) — 캐시에서 이 이슈를 지우기 전에 부모를 찾는다.
      invalidateParentDetail(qc, projectKey, number);
      qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
      // 지운 이슈의 상세는 무효화(재조회)하지 않고 캐시에서 지운다(WP-2036) — 무효화하면 상세가 닫히기 전에
      // 다시 가져와 잠깐 「찾을 수 없음」과 헛 GET(404)이 난다. 선례: useIssueRowMutations 의 useRemoveIssue.
      qc.removeQueries({ queryKey: issueKeys.detail(projectKey, number) });
      // 마지막 이슈를 지우면 그 보고자가 후보에서 빠진다(WP-2493).
      qc.invalidateQueries({ queryKey: issueReporterKeys.all(projectKey) });
      // 지운 뒤 개요의 열린 이슈 수·활동이 바로 바뀌게 개요도 무효화한다(WP-1652).
      qc.invalidateQueries({ queryKey: projectOverviewKey(projectKey) });
      toast.success(messages?.success ?? '이슈를 삭제했습니다');
    },
    onError: (e) => handleApiError(e, messages?.error ?? '이슈 삭제에 실패했습니다'),
  });
}
