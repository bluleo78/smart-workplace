// 이슈 작업 기록 조회·변경 훅(WP-2306) — 변경 성공 시 기록 목록과 이슈 상세(쓴·남은 시간·활동 이력이 상세 응답에 실린다)를 함께 무효화한다.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { issueWorklogsApi } from '../../api/issueWorklogs';
import { handleApiError } from '../../lib/api-error';
import type { CreateWorklogRequest, UpdateWorklogRequest } from '../../types/issueWorklog';
import { invalidateParentDetail } from './parentDetailInvalidation';
import { cycleProgressKey } from './useCycles';
import { issueKeys } from './useIssues';

export const worklogKeys = {
  list: (projectKey: string, number: number) => [...issueKeys.detail(projectKey, number), 'worklogs'] as const,
};

export function useIssueWorklogs(projectKey: string, number: number) {
  return useQuery({
    queryKey: worklogKeys.list(projectKey, number),
    queryFn: () => issueWorklogsApi.list(projectKey, number).then((r) => r.data),
  });
}

/**
 * 기록 목록은 detail 키 아래라 detail 접두 무효화 한 번으로 목록·상세·이력이 모두 갱신된다.
 * (detail 쿼리와 worklogs 쿼리가 같은 접두를 공유한다.)
 * 이슈 목록(search) 응답에도 쓴·남은 시간이 실리므로 목록 캐시도 함께 무효화한다(WP-2306).
 * 부모 상세의 「하위 포함」 합계도 쓴 시간에 따라 바뀌므로 부모 상세도 무효화한다(WP-2307).
 * 사이클 화면의 담은 양·쓴·남은 합(cycleProgress)도 쓴 시간에 따라 바뀌므로 함께 무효화한다(WP-2308).
 */
function useInvalidateIssueTime(projectKey: string, number: number) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: issueKeys.search(projectKey) });
    invalidateParentDetail(qc, projectKey, number);
    qc.invalidateQueries({ queryKey: cycleProgressKey(projectKey) });
    return qc.invalidateQueries({ queryKey: issueKeys.detail(projectKey, number) });
  };
}

export function useCreateWorklog(projectKey: string, number: number) {
  const invalidate = useInvalidateIssueTime(projectKey, number);
  return useMutation({
    mutationFn: (data: CreateWorklogRequest) => issueWorklogsApi.create(projectKey, number, data).then((r) => r.data),
    onSuccess: invalidate,
  });
}

export function useUpdateWorklog(projectKey: string, number: number) {
  const invalidate = useInvalidateIssueTime(projectKey, number);
  return useMutation({
    mutationFn: (p: { id: number; data: UpdateWorklogRequest }) =>
      issueWorklogsApi.update(projectKey, number, p.id, p.data).then((r) => r.data),
    onSuccess: invalidate,
  });
}

export function useDeleteWorklog(projectKey: string, number: number) {
  const invalidate = useInvalidateIssueTime(projectKey, number);
  return useMutation({
    mutationFn: (id: number) => issueWorklogsApi.remove(projectKey, number, id),
    // 결과 안내는 호출별 콜백이 아니라 훅 옵션에 둔다 — 응답 전에 다른 이슈로 옮겨 화면이 내려가도 알려야 한다(WP-3455).
    onSuccess: async () => {
      await invalidate();
      toast.success('작업 기록을 지웠습니다');
    },
    onError: (e) => {
      handleApiError(e, '작업 기록을 지우지 못했습니다');
    },
  });
}
