// 설정 › 구성원 목록의 무한 스크롤 조회(WP-2633) — 역할 이름 배지·역할 필터가 필요해 관리자 전용 /users 를 읽는다.
import { useInfiniteQuery } from '@tanstack/react-query'

import { usersApi } from '../../api/users'
import { nextOffsetPage } from '../../lib/offsetPaging'

/**
 * 구성원 목록(역할 포함) 이어 받기 — 키를 'members' 접두로 두어, 구성원 추가·변경이 하는
 * invalidateQueries(['members']) 가 이 목록도 함께 새로 받게 한다(구성원 디렉터리 키와는 'user-list' 로 갈라 모양이 섞이지 않는다).
 */
export function useInfiniteUserList(
  params: { search?: string; kind?: 'HUMAN' | 'AGENT' | 'ALL'; roleId?: number },
  size = 50,
) {
  return useInfiniteQuery({
    queryKey: ['members', 'user-list', params, size] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => usersApi.listUsers({ ...params, page: pageParam, size }).then((r) => r.data),
    getNextPageParam: nextOffsetPage,
  })
}
