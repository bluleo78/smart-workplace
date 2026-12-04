// 프로젝트 개발 연동 설정(이슈 자동 연결·상태 자동 변경·조회 상태) 훅(WP-2343).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { projectDevSyncApi } from '../../api/projectDevSync';
import type { UpdateProjectDevSyncRequest } from '../../types/projectDevSync';

/** 설정 쿼리 키. */
export const projectDevSyncKey = (projectKey: string) => ['project-dev-sync', projectKey] as const;

/**
 * 설정과 조회 상태를 읽는다. 실패해도 설정 화면의 다른 영역(저장소 폼)이 막히지 않게 재시도를 끈다.
 */
export function useProjectDevSync(projectKey: string) {
  return useQuery({
    queryKey: projectDevSyncKey(projectKey),
    queryFn: () => projectDevSyncApi.get(projectKey).then((r) => r.data),
    retry: false,
    // 창으로 돌아오면 다시 읽는다 — 서버가 주기 조회로 마지막 조회 상태를 바꾸므로 최신을 보인다(useIssueDevelopment 와 같은 방식, 앱 기본은 꺼져 있음).
    refetchOnWindowFocus: true,
  });
}

/**
 * 설정을 바꾼다. 성공하면 설정 쿼리를 응답 값으로 맞추고 다시 읽는다.
 * 자동 연결을 끄거나 켜면 개발 탭·목록의 MR 정보가 달라질 수 있어 이슈 개발 정보(['issue-development'])도 무효화한다.
 */
export function useUpdateProjectDevSync(projectKey: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateProjectDevSyncRequest) => projectDevSyncApi.update(projectKey, body).then((r) => r.data),
    onSuccess: (data) => {
      qc.setQueryData(projectDevSyncKey(projectKey), data);
      qc.invalidateQueries({ queryKey: projectDevSyncKey(projectKey) });
      qc.invalidateQueries({ queryKey: ['issue-development'] });
    },
  });
}
