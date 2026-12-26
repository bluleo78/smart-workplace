import { Crown, Search, UsersRound } from 'lucide-react'
import { useId } from 'react'

import { EmptyState } from '@/components/layout/EmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import type { ContactSelection } from '@/hooks/queries/useContactDetail'
import { useGroupMemberSearch } from '@/hooks/queries/useGroupMemberSearch'
import { useUserGroupDetail } from '@/hooks/queries/useUserGroupDetail'
import { useSetGroupLeader } from '@/hooks/queries/useUserGroupMutations'
import { useAuth } from '@/hooks/useAuth'
import { BUSY_AMBER_ICON_CLASS, BUSY_GHOST_ICON_CLASS, BUSY_ICON_CLASS, preventHeldEnter } from '@/lib/busyControl'
import { failedWithoutData, useNotFoundWithoutData } from '@/lib/queryFailure'
import { SELECTED_SURFACE_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'
import type { UserGroupMemberHit } from '@/types/userGroup'

interface Props {
  groupId: number
  selected: ContactSelection | null
  onSelect: (sel: ContactSelection) => void
  /** 헤더 검색어(URL q). 있으면 이 그룹과 하위 조직 전체에서 찾는다(WP-1000 — 예전엔 직속 구성원만, WP-976). */
  search?: string
  /** 「전체에서 찾기」 — 그룹 범위를 풀고 같은 검색어로 전체 연락처를 찾는다(범위 칩 × 와 같은 동작). */
  onSearchAll?: () => void
  /** 「전체 연락처 보기」 — 그룹이 없거나 볼 수 없을 때(404) 그룹 범위를 풀고 전체 연락처로 돌아간다(WP-1937). 없으면 버튼을 그리지 않는다. */
  onLeaveGroup?: () => void
}

/**
 * 그룹 선택 시 우측 뷰 — 소속 멤버.
 * 예전엔 고른 그룹의 서브트리를 테두리 카드(OrgChartView)로 다시 그렸다 — 왼쪽 트리와 겹치고 관리 버튼이 hover 전용이라 없앴다(WP-978).
 * 하위 조직은 왼쪽 트리가 보이고, 관리(하위 추가·수정·삭제)는 트리 행의 ⋯ 로 옮겼다.
 * 검색하면 하위 조직 구성원까지 서버에서 찾고, 하위 조직 사람은 행에 소속 경로를 붙인다(WP-1000).
 * 조직 리더는 이름 옆 「리더」 배지로 구분하고 서버 정렬대로 맨 위에 온다(WP-1327). 조직도 조직의 직속 구성원 행에는 관리자에게만
 * 리더 지정·해제 버튼을 둔다(트리 ⋯ 관리와 같은 isAdmin 기준).
 */
export function GroupContactView({ groupId, selected, onSelect, search = '', onSearchAll, onLeaveGroup }: Props) {
  const query = useUserGroupDetail(groupId)
  const { data: detail, isLoading } = query
  const searching = search.trim() !== ''
  const found = useGroupMemberSearch(groupId, search)
  const { isAdmin } = useAuth()
  const setLeader = useSetGroupLeader()
  // WP-3179: 멤버 목록(list)의 이름을 보이는 머리 글에서 가져온다 — 검색 중 건수·「하위 조직 포함」까지 같은 글로 읽힌다.
  const headingId = useId()

  // 404 = 삭제됐거나 볼 수 없는 그룹(예전 주소) — 다시 시도해도 같으므로 사유와 전체 연락처 보기만 둔다. 다시 부르는 동안에도
  // 일반 오류 안내로 번쩍 바뀌지 않게 공용 판정을 쓰고, role=status 로 그려 스크린리더가 사유를 읽게 한다(WP-1937).
  const showNotFound = useNotFoundWithoutData(query, groupId)
  if (showNotFound) {
    return (
      <EmptyState
        testId="group-not-found"
        className="h-full justify-center gap-3 p-4"
        icon={UsersRound}
        textRole="status"
        title="그룹을 찾을 수 없거나 볼 수 없습니다"
        description="삭제되었거나 볼 수 있는 권한이 없는 그룹입니다"
        action={
          onLeaveGroup && (
            <Button variant="outline" size="sm" data-testid="group-not-found-leave" onClick={onLeaveGroup}>
              전체 연락처 보기
            </Button>
          )
        }
      />
    )
  }
  // 로딩 판정 — 실패 뒤 다시 시도 중(pending)에도 isLoading 이 참이라 failedWithoutData 로 오류 안내·초점을 유지한다
  // (그룹 상세는 WP-1937, 검색은 WP-881 — ContactDetailPanel 과 같은 규칙).
  const loadingGroup = isLoading && !failedWithoutData(query)
  const loadingSearch = searching && found.isLoading && !failedWithoutData(found)
  if (loadingGroup || loadingSearch)
    return <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
  // detail 만 본다 — 이미 불러온 멤버는 백그라운드 재조회가 실패해도 오류로 덮지 않는다(ContactDetailPanel 과 같은 규칙, WP-1937).
  if (!detail)
    return (
      <div className="p-6">
        <LoadErrorState variant="inline" title="그룹을 불러오지 못했습니다" queries={[query]} testId="group-load-error" />
      </div>
    )
  // 검색만 실패 — 그룹은 불러왔으니 그룹 오류로 보이지 않고 검색을 다시 하게 한다. 전체에서 찾기도 남긴다.
  if (searching && !found.data)
    return (
      <div className="p-6">
        <LoadErrorState variant="inline" title="구성원을 찾지 못했습니다" queries={[found]} testId="group-search-error" />
      </div>
    )

  // 행 = 검색 결과(하위 조직이면 서버가 준 소속 경로). 검색하지 않을 때는 직속 멤버만이라 경로가 없다.
  const rows: UserGroupMemberHit[] = searching ? found.data! : detail.members.map((m) => ({ ...m, groupId, groupPath: [] }))

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="group-contact-view">
      {/* 그룹 이름·조직도 배지 줄은 두지 않는다 — 위치는 페이지 헤더의 브레드크럼(데스크톱)·「‹ 이름」(모바일)이 보인다(WP-977, §B-1). */}
      <div className="flex-1 overflow-y-auto p-4">
        <div id={headingId} className="text-xs font-semibold text-muted-foreground">
          {searching ? `하위 조직 포함 검색 결과 ${rows.length}명` : '소속 멤버'}
        </div>
        {rows.length === 0 ? (
          <div data-testid="group-members-empty" className="py-4 text-sm text-muted-foreground">
            {searching ? `하위 조직까지 찾았지만 「${search.trim()}」 검색 결과가 없습니다` : '소속 멤버가 없습니다'}
          </div>
        ) : (
          // WP-3179: 멤버 목록을 list 로 — 화면 읽기가 행을 항목으로 센다.
          <div role="list" aria-labelledby={headingId} className="mt-2 divide-y rounded-md border">
            {rows.map((m) => {
              const active = selected?.type === m.targetType && selected?.id === m.targetId
              const sub = m.email || m.organization || m.title || ''
              // 보조 줄에 그려지는 글 전체(소속 경로 › · 이메일 등) — 말줄임으로 잘린 뒷부분을 호버 title 로 읽게 한다(WP-2746).
              const pathText = m.groupPath.join(' › ')
              const subLine = [pathText, sub].filter(Boolean).join(' · ')
              // 리더 지정은 조직도 조직의 직속 구성원(MEMBER)에만 — 검색 결과의 하위 조직 사람은 그 조직에서 바꾼다.
              const canToggleLeader =
                isAdmin && detail.visibility === 'SHARED' && m.targetType === 'MEMBER' && m.groupId === groupId
              return (
                <div key={`${m.targetType}-${m.targetId}`} role="listitem" className="flex items-center">
                <button
                  type="button"
                  data-testid={`group-member-${m.targetType}-${m.targetId}`}
                  aria-pressed={active}
                  onClick={() => onSelect({ type: m.targetType, id: m.targetId })}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left',
                    // ContactsPage 연락처 행과 같은 규칙 — 보조 줄이 굵어지지 않게 막대+배경만.
                    active ? SELECTED_SURFACE_CLASS : 'hover:bg-accent/50',
                  )}
                >
                  <span
                    className={cn(
                      'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
                      m.targetType === 'MEMBER'
                        ? 'bg-primary/10 text-primary'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {m.targetType === 'MEMBER' ? '멤버' : '외부'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {/* WP-2746: 말줄임(truncate)으로 잘린 긴 이름을 호버 title 로 전체 읽게 한다(WP-2736 과 같은 방식). */}
                      <span className="truncate text-sm font-medium" title={m.name}>{m.name}</span>
                      {m.leader && (
                        <span
                          data-testid={`group-member-leader-${m.targetType}-${m.targetId}`}
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                        >
                          <Crown className="h-3 w-3" aria-hidden />
                          리더
                        </span>
                      )}
                    </span>
                    {/* 하위 조직 사람은 소속 경로를 앞에 — 「그 그룹에 없는 사람」처럼 보이지 않게(WP-1000). */}
                    <span className="block truncate text-xs text-muted-foreground" title={subLine || undefined}>
                      {m.groupPath.length > 0 && (
                        <span data-testid={`group-member-path-${m.targetType}-${m.targetId}`}>
                          {pathText}
                          {sub && ' · '}
                        </span>
                      )}
                      {sub}
                    </span>
                  </span>
                </button>
                {canToggleLeader && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid={`group-member-leader-toggle-${m.targetId}`}
                    aria-label={m.leader ? `${m.name} 리더 해제` : `${m.name} 리더로 지정`}
                    title={m.leader ? '리더 해제' : '리더로 지정'}
                    aria-pressed={!!m.leader}
                    // 처리 중에도 disabled 를 쓰지 않는다 — 누른 단추의 초점이 body 로 빠진다(WP-3668). 알리기만 하고 누름은 직접 막는다.
                    aria-disabled={setLeader.isPending || undefined}
                    aria-busy={
                      (setLeader.isPending && setLeader.variables.id === groupId && setLeader.variables.userId === m.targetId) || undefined
                    }
                    // 초점이 남으므로, 누르고 있는 Enter 의 반복 입력이 지정·해제를 되풀이하지 않게 막는다.
                    onKeyDown={preventHeldEnter}
                    onClick={() => {
                      if (setLeader.isPending) return
                      setLeader.mutate({ id: groupId, userId: m.targetId, leader: !m.leader })
                    }}
                    className={cn(
                      'mr-2 shrink-0',
                      m.leader ? 'text-amber-600' : 'text-muted-foreground',
                      // 옅게 하되 리더의 호박색은 지킨다 — 회색이 되면 처리하는 동안 다른 리더까지 해제된 것처럼 보인다.
                      setLeader.isPending && [
                        'cursor-progress',
                        BUSY_GHOST_ICON_CLASS,
                        m.leader ? BUSY_AMBER_ICON_CLASS : BUSY_ICON_CLASS,
                      ],
                    )}
                  >
                    <Crown className="h-4 w-4" />
                  </Button>
                )}
                </div>
              )
            })}
          </div>
        )}
        {/* 검색 결과 아래 범위 해제 — 그룹 밖에 있는 사람을 찾으려면 같은 검색어로 전체에서 다시 찾는다(§B-1 「범위」). */}
        {searching && onSearchAll && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="group-search-all"
            onClick={onSearchAll}
            className="mt-3 text-muted-foreground"
          >
            <Search className="h-3.5 w-3.5" />
            전체에서 「{search.trim()}」 찾기
          </Button>
        )}
      </div>
    </div>
  )
}
