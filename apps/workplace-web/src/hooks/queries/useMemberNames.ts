// 구성원 id → 이름(WP-3193) — 저장해 둔 사람이 뒤에 정지돼도 번호가 아니라 이름을 보이려는 곳용.
import { useQueries } from '@tanstack/react-query'

import { membersApi } from '../../api/members'
import { memberKeys, useAllMembers } from './useMembers'

/** 활성 구성원 목록에서 찾고, 목록에 없는 ids(정지·탈퇴)만 한 명씩 받는다. 아직 모르면 undefined. */
export function useMemberNames(ids: number[]): (id: number) => string | undefined {
  const members = useAllMembers()
  const active = members.data ?? []
  // 목록을 받는 중이면 기다린다. 목록이 실패했으면 모두 한 명씩 받는다.
  const settled = members.data != null || members.isError
  const missing = settled ? [...new Set(ids)].filter((id) => !active.some((m) => m.userId === id)) : []
  const others = useQueries({
    queries: missing.map((id) => ({
      queryKey: memberKeys.detail(id),
      queryFn: () => membersApi.getMember(id).then((r) => r.data),
      // 지워진 사람(404)은 다시 물어도 같다 — 사람 카드와 같은 규칙.
      retry: false,
    })),
  })
  return (id) => (active.find((m) => m.userId === id) ?? others[missing.indexOf(id)]?.data)?.name
}
