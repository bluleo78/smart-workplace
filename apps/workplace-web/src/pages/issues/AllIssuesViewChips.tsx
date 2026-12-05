// 「모든 이슈」 저장 뷰 칩 줄(WP-2318) — 저장된 뷰 칩 + 「뷰 저장」 + 칩별 ⋯ 메뉴(고정·수정·삭제).
// 프로젝트 화면의 ViewChipBar 모양·클래스·확인 문구를 그대로 쓰되, 뷰 저장소가 프로젝트가 아니라 내 계정(/me/saved-views)이다.
// 칩을 누르면 주소가 그 뷰의 query 로 바뀌고, 지금 주소가 뷰 query 와 같으면(allIssuesViewMatches) 그 칩이 활성이다.
import { Pencil, Plus, Star, Trash2, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { useAuth } from '@/hooks/useAuth'
import { allIssuesQueryKey, allIssuesViewPath, stripViewOnlyParams } from '@/lib/allIssuesViewQuery'
import { canDeleteSavedView } from '@/lib/projectPermissions'
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import {
  useAllIssuesSavedViews,
  useCreateAllIssuesView,
  useDeleteAllIssuesView,
  usePinAllIssuesView,
  useUpdateAllIssuesView,
} from '../../hooks/queries/useSavedViews'
import type { SavedViewResponse } from '../../types/savedView'
import { DeleteViewConfirm } from '../projects/components/DeleteViewConfirm'
import { SaveViewDialog } from '../projects/components/SaveViewDialog'
import { VIEW_MENU_TRIGGER_CLASS } from '../projects/components/viewChipStyles'

export function AllIssuesViewChips() {
  const viewsData = useAllIssuesSavedViews().data
  // 데이터가 없을 때 매 렌더 새 빈 배열이 되지 않게 메모 — 아래 뷰별 정규 쿼리 메모의 의존성이다.
  const views = useMemo(() => viewsData ?? [], [viewsData])
  const del = useDeleteAllIssuesView()
  const pin = usePinAllIssuesView()
  // 저장·수정 함수를 SaveViewDialog 에 주입 — 프로젝트 뷰 대신 내 계정의 「모든 이슈」 뷰로 저장된다.
  const create = useCreateAllIssuesView()
  const update = useUpdateAllIssuesView()
  const mutations = useMemo(() => ({ create, update }), [create, update])
  const navigate = useNavigate()
  const { search } = useLocation()
  // 테넌트 ADMIN 은 남의 공유 뷰도 삭제(모더레이션)할 수 있다 — 서버 규칙과 같다. 수정·고정은 내 뷰만.
  const { isAdmin } = useAuth()
  // 저장할 현재 조건(view·cols 제외)과 활성 판정용 정규 쿼리 — 주소가 바뀔 때만, 뷰별 정규 쿼리는 목록이 바뀔 때만 계산한다.
  const query = useMemo(() => stripViewOnlyParams(search), [search])
  const currentKey = useMemo(() => allIssuesQueryKey(search), [search])
  const viewKeys = useMemo(() => views.map((v) => allIssuesQueryKey(v.query)), [views])
  const [saveOpen, setSaveOpen] = useState(false)
  // 이름·조건을 고칠 뷰 — null 이면 수정 창 닫힘.
  const [editing, setEditing] = useState<SavedViewResponse | null>(null)
  // 삭제 확인 대상 뷰 id — null 이면 닫힘.
  const [deleteTargetId, setDeleteTargetId] = useState<number | null>(null)

  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-2" data-testid="all-issues-view-chips">
      {views.map((v, i) => {
        const active = viewKeys[i] === currentKey
        const canDelete = canDeleteSavedView(v, isAdmin)
        return (
          <div key={v.id} className="group flex items-center">
            <button
              type="button"
              data-testid={`view-chip-${v.id}`}
              aria-pressed={active}
              onClick={() => navigate(allIssuesViewPath(v.query))}
              className={cn(
                'flex min-w-0 items-center gap-1 rounded-full border py-1 pl-3 pr-2 text-sm',
                active ? cn(TOGGLE_ON_CLASS, 'font-medium') : 'text-muted-foreground hover:bg-accent/50',
              )}
            >
              {v.visibility === 'SHARED' && <Users className="h-3.5 w-3.5 shrink-0" aria-label="공유" />}
              {/* 이름은 최대 60자 — 240px 에서 말줄임, 전체 이름은 title(툴팁)(WP-502). */}
              <span className="max-w-60 truncate" title={v.name}>
                {v.name}
              </span>
            </button>
            {(v.mine || canDelete) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  data-testid={`view-chip-menu-${v.id}`}
                  aria-label="뷰 메뉴"
                  className={VIEW_MENU_TRIGGER_CLASS}
                >
                  ⋯
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {v.mine && (
                    <>
                      <DropdownMenuItem
                        data-testid={`view-pin-${v.id}`}
                        onSelect={() => pin.mutate({ id: v.id, pinned: !v.pinned })}
                      >
                        <Star className={cn('mr-2 h-4 w-4', v.pinned && 'fill-current')} />
                        {v.pinned ? '고정 해제' : '사이드바에 고정'}
                      </DropdownMenuItem>
                      <DropdownMenuItem data-testid={`view-edit-${v.id}`} onSelect={() => setEditing(v)}>
                        <Pencil className="mr-2 h-4 w-4" /> 이름·조건 고치기
                      </DropdownMenuItem>
                    </>
                  )}
                  {canDelete && (
                    <DropdownMenuItem
                      data-testid={`view-delete-${v.id}`}
                      onSelect={() => setDeleteTargetId(v.id)}
                      className="text-destructive"
                    >
                      <Trash2 className="mr-2 h-4 w-4" /> 삭제
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )
      })}

      {/* 빈 조건(필터 없음)은 저장할 수 없다 — 서버 NotBlank 위반을 미리 막는다. */}
      <button
        type="button"
        data-testid="save-view-button"
        onClick={() => setSaveOpen(true)}
        disabled={!query}
        title={!query ? '필터를 먼저 적용하세요' : undefined}
        className="flex items-center gap-1 rounded-full border border-dashed px-3 py-1 text-sm text-muted-foreground hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <Plus className="h-3.5 w-3.5" /> 뷰 저장
      </button>

      <SaveViewDialog projectKey="" mutations={mutations} query={query} open={saveOpen} onOpenChange={setSaveOpen} />

      {/* 수정 창 — key 로 리마운트해 고른 뷰의 이름·공개 범위를 초기값으로 채운다. 「현재 필터로 갱신」 을 켜면 현재 조건으로 덮어쓴다. */}
      {editing && (
        <SaveViewDialog
          key={editing.id}
          projectKey=""
          mutations={mutations}
          query={query}
          editing={editing}
          open
          onOpenChange={(v) => {
            if (!v) setEditing(null)
          }}
        />
      )}

      {/* 삭제 확인 — 프로젝트 뷰와 같은 문구(공용 컴포넌트). */}
      <DeleteViewConfirm
        open={deleteTargetId !== null}
        targetName={views.find((v) => v.id === deleteTargetId)?.name}
        onClose={() => setDeleteTargetId(null)}
        onConfirm={() => {
          if (deleteTargetId !== null) del.mutate(deleteTargetId)
        }}
      />
    </div>
  )
}
