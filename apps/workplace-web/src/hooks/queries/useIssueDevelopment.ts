// 이슈 개발 정보(GitLab 브랜치·커밋·MR) 조회 훅(WP-2341).

import { useQuery } from '@tanstack/react-query';

import { issueDevelopmentApi } from '../../api/issueDevelopment';
/**
 * 개발 정보 쿼리 키 — 이슈 상세 키(issueKeys.detail) 접두 밖에 둔다.
 * 이슈 상세 무효화(코멘트·속성 변경마다 일어난다)에 끌려가 /development(서버가 GitLab 캐시를 읽는 호출)가 불필요하게 다시 나가지 않게 하기 위함 —
 * 이 정보는 서버 2분 주기 동기화로만 바뀌므로 자체 staleTime·refetchInterval 로 충분하다.
 */
export const developmentKey = (projectKey: string, number: number) => ['issue-development', projectKey, number] as const;

/**
 * 서버가 2분마다 GitLab 을 조회해 저장하므로 연결된 프로젝트는 화면도 2분마다 다시 읽는다(30초 안에는 신선 취급).
 * 연결되지 않은 프로젝트(또는 아직 응답이 없을 때)는 주기 조회를 하지 않는다 — 바뀔 일이 드물어 계속 부를 이유가 없다.
 * 창으로 돌아오면 바로 다시 읽는다 — 앱 전체 기본은 refetchOnWindowFocus: false 라 여기서만 켠다(다른 도구에서 MR 을 연 뒤 돌아온 때 최신을 보이기 위함).
 * 권한·연결 오류에 재시도로 화면을 지연시키지 않도록 retry 를 끈다.
 */
export function useIssueDevelopment(projectKey: string, number: number) {
  return useQuery({
    queryKey: developmentKey(projectKey, number),
    queryFn: () => issueDevelopmentApi.get(projectKey, number).then((r) => r.data),
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data?.connected ? 120_000 : false),
    refetchOnWindowFocus: true,
    retry: false,
  });
}
