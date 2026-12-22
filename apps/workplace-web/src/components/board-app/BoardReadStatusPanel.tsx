// 글 화면 옆 「읽음 현황」「게시 범위」 카드(WP-3167) — 글쓴이·게시판 관리자만 띄운다. 수·막대·안 읽은/읽은 탭·이름 검색·부서별 접기·다시 알림.
import { Bell, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { useId, useState } from 'react'

import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FilterInput } from '@/components/ui/filter-input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useBoardReadStatus, useRemindBoardPost } from '@/hooks/queries/useBoardMustRead'
import { boardScopeLabel } from '@/lib/boardGroups'
import { groupByDepartment, type ReadStatusPerson } from '@/lib/boardReadStatus'
import { formatMonthDayClock, formatUntilDate, kstDateKey } from '@/lib/formatters'
import type { BoardPostDetail, BoardReadStatus } from '@/types/board'

export function BoardReadStatusPanel({ post }: { post: BoardPostDetail }) {
  const status = useBoardReadStatus(post.id)
  const titleId = useId()
  const scopeId = useId()
  return (
    <>
      <section aria-labelledby={titleId} className="space-y-3 rounded-lg border p-4">
        <h2 id={titleId} className="text-sm font-semibold">
          읽음 현황
        </h2>
        {status.data ? (
          <ReadStatusBody post={post} status={status.data} />
        ) : status.isError ? (
          <LoadErrorState variant="inline" title="읽음 현황을 불러오지 못했습니다" queries={[status]} testId="board-read-status-error" />
        ) : (
          <div role="status" aria-label="읽음 현황을 불러오는 중">
            <Skeleton className="h-32 w-full" />
          </div>
        )}
      </section>
      <section aria-labelledby={scopeId} className="space-y-1 rounded-lg border p-4">
        <h2 id={scopeId} className="text-sm font-semibold">
          게시 범위
        </h2>
        <p className="text-sm text-muted-foreground">
          {[
            `${boardScopeLabel(post.board)}${status.data ? ` ${status.data.total}명` : ''}`,
            post.mustReadUntil && `필독 ${formatUntilDate(post.mustReadUntil)}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </section>
    </>
  )
}

/** 명단이 이보다 많으면 부서를 접은 채 연다 — 수백 줄을 한 번에 그리지 않게. */
const COLLAPSE_OVER = 200

/** 다시 알릴 수 없는 까닭 — 보낼 수 있으면 null. */
function remindBlockedReason(ended: boolean, status: BoardReadStatus): string | null {
  if (ended) return '필독 기간이 끝났습니다'
  if (status.remindedToday) return '오늘 이미 알렸습니다'
  return status.canRemind ? null : '다시 알림을 받을 사람이 없습니다'
}

function ReadStatusBody({ post, status }: { post: BoardPostDetail; status: BoardReadStatus }) {
  const [query, setQuery] = useState('')
  const remind = useRemindBoardPost(post.id)
  const reasonId = useId()
  const percent = status.total ? Math.round((status.readCount / status.total) * 100) : 0
  // 끝 날짜는 그날까지(KST) — 게시판이 필독을 끈 것(mustRead=false, 날짜는 남음)과 구분한다.
  const ended = post.mustReadUntil != null && post.mustReadUntil < kstDateKey(new Date())
  // 기간이 끝났거나 필독 중일 때만 다시 알림 자리를 둔다.
  const reason = post.mustRead || ended ? remindBlockedReason(ended, status) : null
  return (
    <>
      <p data-testid="read-status-count">
        <span className="text-2xl font-bold">{status.readCount}</span>
        <span className="text-sm text-muted-foreground"> / {status.total}명</span>
      </p>
      {status.total > 0 && (
        <div
          role="progressbar"
          aria-label="읽음 비율"
          aria-valuemin={0}
          aria-valuemax={status.total}
          aria-valuenow={status.readCount}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
      )}
      <Tabs defaultValue="unread">
        <TabsList aria-label="읽음 여부">
          <TabsTrigger value="unread" className="pointer-coarse:min-h-11">
            안 읽은 {status.unread.length}명
          </TabsTrigger>
          <TabsTrigger value="read" className="pointer-coarse:min-h-11">
            읽은 {status.read.length}명
          </TabsTrigger>
        </TabsList>
        <FilterInput placeholder="이름 검색" value={query} onChange={setQuery} className="mt-2 max-w-none" />
        <TabsContent value="unread">
          <People people={status.unread.map((person) => ({ person }))} query={query} empty={status.total > 0 ? '모두 읽었습니다' : '대상이 없습니다'} />
        </TabsContent>
        <TabsContent value="read">
          <People people={status.read} query={query} empty="아직 읽은 사람이 없습니다" />
        </TabsContent>
      </Tabs>
      {/* 필독 기간이 끝난 글은 현황만 — 다시 알릴 수 없고 까닭만 알린다. */}
      {(post.mustRead || reason) && (
        <div className="space-y-1">
          {post.mustRead && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-auto min-h-8 w-full whitespace-normal pointer-coarse:min-h-11"
              disabled={reason != null || remind.isPending}
              aria-describedby={reason ? reasonId : undefined}
              onClick={() => remind.mutate()}
            >
              {remind.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Bell aria-hidden="true" />}
              안 읽은 사람에게 다시 알림
            </Button>
          )}
          {reason && (
            <p id={reasonId} className="text-center text-xs text-muted-foreground">
              {reason}
            </p>
          )}
        </div>
      )}
    </>
  )
}

/** 부서별로 접는 명단 — 사람이 많으면 접은 채 연다. 검색 중에는 접어 둔 부서도 편다. */
function People({ people, query, empty }: { people: ReadStatusPerson[]; query: string; empty: string }) {
  // 사람이 직접 펴거나 접은 부서만 담는다 — 나머지는 인원수로 정한 기본값.
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const openByDefault = people.length <= COLLAPSE_OVER
  const groups = groupByDepartment(people, query)
  if (groups.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">{people.length === 0 ? empty : '검색 결과가 없습니다'}</p>
  }
  return (
    <div className="max-h-80 space-y-1 overflow-y-auto">
      {groups.map(([department, entries]) => {
        const open = query.trim() !== '' || (toggled[department] ?? openByDefault)
        const Chevron = open ? ChevronDown : ChevronRight
        return (
          <Collapsible
            key={department}
            open={open}
            onOpenChange={(next) => {
              // 검색 중에는 모두 편 채라 누름을 무시한다 — 접어 둔 상태가 몰래 바뀌지 않게.
              if (query.trim()) return
              setToggled((t) => ({ ...t, [department]: next }))
            }}
          >
            <CollapsibleTrigger className="flex w-full items-center gap-1 rounded-sm py-1 text-left text-xs font-semibold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11">
              <Chevron className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate" title={department}>
                {department}
              </span>
              <span className="shrink-0">{entries.length}명</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="space-y-1 pb-1 pl-5">
                {entries.map(({ person, confirmedAt }, i) => (
                  <li key={person.userId ?? `unknown-${i}`} className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">{person.name}</span>
                    {confirmedAt && <span className="shrink-0 text-xs text-muted-foreground">{formatMonthDayClock(confirmedAt)}</span>}
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
}
