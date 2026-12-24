// 위키 @ 멘션 통합 검색 — 유저·위키페이지·이슈를 한 쿼리로 병합한다.
// 세 백엔드 엔드포인트를 병렬 호출(Promise.allSettled) 후 타입별 상위 N개씩 합쳐 후보 리스트를 만든다(실패가 섞이고 후보가 0건이면 실패).
// 응답 봉투가 셋 다 달라(유저=PageResponse.content, 페이지=배열, 이슈=items) 여기서 정규화한다.

import { useQuery } from '@tanstack/react-query'

import { fetchMeIssues } from '../../api/meIssues'
import { membersApi } from '../../api/members'
import { wikiApi } from '../../api/wiki'
import { displayNameOf, usernameHandle } from '../../lib/utils'
import type { MemberSummary } from '../../types/member'
import type { WikiMentionType } from '../../types/wiki'

// 멘션 피커 한 행 — mtype/id 가 삽입될 노드 attrs 의 원천, label/sublabel 은 표시용.
export interface WikiEntityCandidate {
  mtype: WikiMentionType
  id: number
  label: string
  sublabel?: string
}

/**
 * USER 후보 행 — label=이름(없으면 username), sublabel=usernameHandle(username)(이메일형 아이디는 @ 를 또 붙이지 않는다, WP-1880).
 * 이름 없는 이메일형 사용자는 label 과 sublabel 이 같은 글자라 피커 행에 두 번 보이므로 sublabel 을 뺀다(WP-1880 리뷰 후속).
 */
export function userMentionCandidate(u: Pick<MemberSummary, 'userId' | 'name' | 'username'>): WikiEntityCandidate {
  // 라벨은 서버 멘션 라벨과 같은 규칙(displayNameOf — 공백뿐인 이름은 없는 것)이라 삽입한 탭과 다른 탭의 칩이 같다(WP-1897).
  const label = displayNameOf(u)
  const handle = usernameHandle(u.username)
  // 이름이 있는 사용자는 이름이 아이디와 같아 보여도 아이디 행을 남긴다 — 이름 없는 경우만 겹침을 뺀다.
  const duplicate = !u.name?.trim() && handle === label
  return { mtype: 'USER', id: u.userId, label, sublabel: duplicate ? undefined : handle }
}

// 타입별 최대 후보 수 — 셋을 합쳐도 메뉴가 너무 길지 않게 제한.
const PER_TYPE = 5

export const wikiEntitySearchKeys = {
  search: (query: string, spaceId: number) =>
    ['wiki', 'entity-search', spaceId, query] as const,
}

/**
 * @ 멘션 통합 검색 훅. query 가 비면 비활성(빈 결과). spaceId 는 위키 검색의 우선 스페이스.
 * 세 소스를 병렬 호출하되, 일부가 실패해도 나머지 후보는 보인다.
 * 하나라도 실패했는데 후보가 0건이면 없는 것인지 못 찾은 것인지 알 수 없으므로 「결과 없음」과 구분되게 실패로 끝난다(WP-3412).
 */
export function useWikiEntitySearch(query: string, spaceId: number) {
  const trimmed = query.trim()
  return useQuery<WikiEntityCandidate[]>({
    queryKey: wikiEntitySearchKeys.search(trimmed, spaceId),
    queryFn: async () => {
      // 유저: 구성원 디렉터리(/members) 검색.
      // #833: 이전에는 계정 관리 API(/users, ADMIN 전용)를 써서 일반 구성원은 @유저 멘션이 통째로
      // 비어 보였다 — 사람을 고르는 일은 디렉터리 조회다.
      const usersP = membersApi.getMembers({ search: trimmed, size: PER_TYPE }).then((r) => r.data.content)
      // 위키 페이지: WikiSearchResult[]. 스페이스 제한 없이(멤버 스페이스 전체) 검색하고,
      // 아래에서 현재 spaceId 를 앞으로 정렬해 "현재 스페이스 우선"을 만든다(크로스-스페이스 멘션 허용).
      const pagesP = wikiApi.search(trimmed).then((r) => r.data)
      // 이슈: /me/issues?q= 횡단 검색 → IssueSearchResponse.items.
      const issuesP = fetchMeIssues({ q: trimmed }, null, PER_TYPE).then((r) => r.items)

      // 실패한 소스는 빈 배열로 둔다.
      const [userResult, pageResult, issueResult] = await Promise.allSettled([usersP, pagesP, issuesP])
      const users = userResult.status === 'fulfilled' ? userResult.value : []
      const pages = pageResult.status === 'fulfilled' ? pageResult.value : []
      const issues = issueResult.status === 'fulfilled' ? issueResult.value : []

      const candidates: WikiEntityCandidate[] = []
      for (const u of users.slice(0, PER_TYPE)) {
        candidates.push(userMentionCandidate(u))
      }
      // PAGE — 현재 spaceId 를 앞으로 안정 정렬(우선) 후 상위 N. label=title, sublabel=스페이스명.
      const rankedPages = [...pages].sort(
        (a, b) => Number(b.spaceId === spaceId) - Number(a.spaceId === spaceId),
      )
      for (const p of rankedPages.slice(0, PER_TYPE)) {
        candidates.push({ mtype: 'PAGE', id: p.id, label: p.title, sublabel: p.spaceName })
      }
      // ISSUE — label=title, sublabel={projectKey}-{number}.
      for (const i of issues.slice(0, PER_TYPE)) {
        candidates.push({
          mtype: 'ISSUE',
          id: i.id,
          label: i.title,
          sublabel: `${i.projectKey}-${i.number}`,
        })
      }
      // 실패가 섞인 0건은 결과로 저장하지 않는다 — 저장하면 30초 동안 「결과 없음」이 남는다(WP-3412).
      if (candidates.length === 0) {
        const failure = [userResult, pageResult, issueResult].find((r) => r.status === 'rejected')
        if (failure) throw failure.reason
      }
      return candidates
    },
    // query 비면 호출 안 함 — 빈 메뉴.
    enabled: trimmed.length >= 1,
    // 연속 타이핑 중 동일 query 재요청 억제(useUserSearch 패턴).
    staleTime: 30_000,
    // 다시 시도하지 않고 실패를 바로 알린다 — 글자를 고치면 다시 찾는다(WP-3412).
    retry: false,
  })
}
