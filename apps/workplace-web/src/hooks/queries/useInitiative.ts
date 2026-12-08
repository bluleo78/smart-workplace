// 이니셔티브(WP-2511) 데이터 훅 — 요약·미완료 이슈 조회와 에픽 담기/빼기 mutation.

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { initiativesApi } from '../../api/initiatives';
import { updateIssueParent } from '../../api/issueParent';
import { handleApiError } from '../../lib/api-error';
import type { InitiativeOpenIssuesResponse } from '../../types/issue';
import { isInitiativeDetailQuery, isInitiativeQueryKey, issueKeys } from './useIssues';

/** 미완료 이슈 한 페이지 크기 — 서버 최대값. */
const OPEN_ISSUES_PAGE_SIZE = 100;

/**
 * 이니셔티브 쿼리는 늘 낡은 것으로 보고 창으로 돌아올 때도 다시 읽는다(WP-2511 리뷰 후속) — 담긴 에픽의 하위는 다른 프로젝트에서 바뀌는데
 * 그 변경 훅들은 자기 프로젝트 캐시만 무효화한다. 상세를 열어 둔 채 다른 사람이 바꾼 것은 다시 열거나 돌아올 때까지 보이지 않는다(실시간
 * 갱신은 이 판 범위 밖). 펼친 미완료 목록은 다시 읽을 때 받아 둔 쪽을 모두 다시 받는다 — 보통 한두 쪽이다.
 */
const ALWAYS_FRESH = { staleTime: 0, refetchOnWindowFocus: true } as const;

/** 이니셔티브 요약 — 이니셔티브 이슈 상세에서만(enabled) 읽는다. */
export function useInitiativeSummary(projectKey: string, number: number, enabled: boolean) {
  return useQuery({
    queryKey: issueKeys.initiativeSummary(projectKey, number),
    queryFn: () => initiativesApi.summary(projectKey, number),
    ...ALWAYS_FRESH,
    enabled,
  });
}

/** 담긴 에픽들의 미완료 이슈 — 커서로 100건씩 「더 보기」. */
export function useInitiativeOpenIssues(projectKey: string, number: number, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: issueKeys.initiativeOpenIssues(projectKey, number),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      initiativesApi.openIssues(projectKey, number, { cursor: pageParam, size: OPEN_ISSUES_PAGE_SIZE }),
    getNextPageParam: (last: InitiativeOpenIssuesResponse) => last.nextCursor ?? undefined,
    ...ALWAYS_FRESH,
    enabled,
  });
}

/**
 * 에픽을 이니셔티브에 담거나(attach) 뺀다 — 에픽의 상위를 이 이니셔티브로 지정/해제한다.
 * 성공하면 모든 이니셔티브의 요약·미완료 목록(옛 이니셔티브 포함)과 그 에픽의 상세·검색을 다시 읽는다.
 */
export function useSetEpicInitiative(initiativeProjectKey: string, initiativeNumber: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ epic, attach }: { epic: { projectKey: string; number: number }; attach: boolean }) =>
      updateIssueParent(
        epic.projectKey,
        epic.number,
        attach ? { projectKey: initiativeProjectKey, number: initiativeNumber } : null,
      ),
    onSuccess: (_data, { epic, attach }) => {
      // 이 이니셔티브만이 아니라 캐시된 모든 이니셔티브의 요약·미완료 목록·상세(담긴 에픽 수 — 삭제 확인 문구가 쓴다)를 다시 읽는다 — 이미
      // 다른 이니셔티브에 담긴 에픽을 옮겨 담으면 옛 이니셔티브(다른 프로젝트일 수 있다)도 바뀌는데, 그 에픽의 캐시가 없으면 옛 이니셔티브를
      // 찾을 길이 없어 키 이름 칸과 상세 데이터의 유형으로 가린다(WP-2511 리뷰 후속).
      qc.invalidateQueries({ predicate: (q) => isInitiativeQueryKey(q.queryKey) || isInitiativeDetailQuery(q.queryKey, q.state.data) });
      qc.invalidateQueries({ queryKey: issueKeys.detail(epic.projectKey, epic.number) });
      qc.invalidateQueries({ queryKey: issueKeys.search(epic.projectKey) });
      toast.success(attach ? '에픽을 담았습니다' : '에픽을 뺐습니다');
    },
    onError: (e, { attach }) => handleApiError(e, attach ? '에픽을 담지 못했습니다' : '에픽을 빼지 못했습니다'),
  });
}
