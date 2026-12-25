// 메일 할 일 제안 화면(WP-2392) — 최근 14일 메일에서 뽑은 할 일을 종류별로 묶어 보이고, 「할 일 아님」으로 걸러내거나 담는다.
// 탭은 URL tab 파라미터(없음 = 제안, accepted = 담은 할 일, done = 자동 완료·직접 완료된 「완료」). 「담기」는 대화상자(MailTodoAcceptDialog)로 연다.
import { ListTodo } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MailPausedStatus } from '@/components/mail/MailPausedStatus'
import { useMailListUnavailable } from '@/components/mail/useMailListUnavailable'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTabNavigate } from '@/hooks/useTabNavigate'
import { groupMailTodos, sameMailCounts } from '@/lib/mailTodo'
import type { MailTodoSuggestion } from '@/types/mailTodo'

import {
  useCompleteMailTodo,
  useCompletingMailTodoIds,
  useConfirmingMailTodoIds,
  useConfirmMailTodoDone,
  useDismissingMailTodoIds,
  useDismissMailTodo,
  useKeepingMailTodoIds,
  useKeepMailTodoOpen,
  useMailTodos,
  useReopeningMailTodoIds,
  useReopenMailTodo,
  useUndoingMailTodoIds,
  useUndoMailTodoComplete,
} from '../../hooks/queries/useMailTodos'
import { MailTodoAcceptDialog } from './MailTodoAcceptDialog'
import { MailTodoCard } from './MailTodoCard'
import { MailTodoCompletedCard } from './MailTodoCompletedCard'
import { MailTodoDoneCard } from './MailTodoDoneCard'
import { MailTodoLikelyDoneCard } from './MailTodoLikelyDoneCard'

/** 할 일 제안 — 제목·부제·탭 + 가운데 칼럼 목록(제안 목록은 내 전체 계정 기준이라 계정 prop 이 없다). */
type MailTodoTab = 'suggested' | 'accepted' | 'done'

/** URL tab 파라미터 → 탭 값(없거나 모르는 값 = 제안). */
function parseTab(raw: string | null): MailTodoTab {
  return raw === 'accepted' || raw === 'done' ? raw : 'suggested'
}

/** 할 일 제안 — 제목·부제·탭 + 가운데 칼럼 목록(제안 목록은 내 전체 계정 기준이라 계정 prop 이 없다). */
export function MailTodoPage() {
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  const goTab = useTabNavigate()
  const tab = parseTab(params.get('tab'))
  // 제안 목록은 탭과 무관하게 받는다 — 세 탭 숫자(응답의 건수)와 담기 기본 프로젝트가 여기서 온다.
  // 담은·완료 목록은 그 탭을 볼 때만 받는다(WP-2394).
  const suggestedQuery = useMailTodos('SUGGESTED')
  const acceptedQuery = useMailTodos('ACCEPTED', { enabled: tab === 'accepted' })
  const doneQuery = useMailTodos('DONE', { enabled: tab === 'done' })
  const undo = useUndoMailTodoComplete()
  const undoingIds = useUndoingMailTodoIds()
  const confirmDone = useConfirmMailTodoDone()
  const confirmingIds = useConfirmingMailTodoIds()
  const keepOpen = useKeepMailTodoOpen()
  const keepingIds = useKeepingMailTodoIds()
  const dismiss = useDismissMailTodo()
  // 「할 일 아님」 진행 중인 카드 id 집합 — 여러 카드를 동시에 눌러도 각각 연타를 막는다.
  const dismissingIds = useDismissingMailTodoIds()
  // 「이미 완료」 — 이슈 없이 제안만 완료로 옮긴다(WP-2973). 진행 중 카드 id 집합으로 카드별 연타를 막는다.
  const complete = useCompleteMailTodo()
  const completingIds = useCompletingMailTodoIds()
  // 완료 탭 「직접 완료」 카드의 「되돌리기」 — 진행 중 카드 id 집합으로 카드별 연타를 막는다(WP-2973).
  const reopen = useReopenMailTodo()
  const reopeningIds = useReopeningMailTodoIds()
  // 담기 대상 — 있으면 담기 대화상자가 열려 있다.
  const [acceptTarget, setAcceptTarget] = useState<MailTodoSuggestion | null>(null)

  // 탭은 주소의 tab 파라미터 — 다른 파라미터(folder 등)는 두고 push 한다. 마우스 한 번에 두 번 불려도 기록은 하나(WP-3433).
  const setTab = (next: string) => {
    const nextParams = new URLSearchParams(params)
    const value = parseTab(next)
    if (value === 'suggested') nextParams.delete('tab')
    else nextParams.set('tab', value)
    goTab(`${pathname}?${nextParams}`)
  }

  const suggestedItems = suggestedQuery.data?.items ?? []
  const counts = sameMailCounts(suggestedItems)

  /** 탭별 설정 — 조회, 빈 상태 문구, 목록 그리기. */
  const tabs: Record<MailTodoTab, { query: typeof suggestedQuery; emptyTitle: string; emptyDescription?: string; render: (items: MailTodoSuggestion[]) => ReactNode }> = {
    suggested: {
      query: suggestedQuery,
      emptyTitle: '새 할 일 제안 없음',
      emptyDescription: '최근 14일 메일 기준',
      render: (items) => (
        <div className="space-y-6">
          {groupMailTodos(items).map((g) => (
            <section key={g.kind} className="space-y-3">
              <h2 data-testid={`mail-todo-group-${g.kind}`} className="text-sm font-semibold">
                {g.label} {g.items.length}
              </h2>
              {g.items.map((i) => (
                <MailTodoCard
                  key={i.id}
                  item={i}
                  sameMailCount={counts.get(i.messageId) ?? 1}
                  dismissing={dismissingIds.has(i.id)}
                  completing={completingIds.has(i.id)}
                  onDismiss={() => dismiss.mutate(i.id)}
                  onComplete={() => complete.mutate(i.id)}
                  onAccept={() => setAcceptTarget(i)}
                />
              ))}
            </section>
          ))}
        </div>
      ),
    },
    accepted: {
      query: acceptedQuery,
      emptyTitle: '담은 할 일 없음',
      render: (items) => (
        <div className="space-y-3">
          {items.map((i) => (
            <MailTodoCard key={i.id} item={i} />
          ))}
        </div>
      ),
    },
    done: {
      query: doneQuery,
      emptyTitle: '완료된 할 일 없음',
      render: (items) => {
        // 두 묶음 — 사용자가 직접 완료로 옮긴 건(COMPLETED)은 「직접 완료」, 나머지(자동 완료·완료된 듯)는 「확인할 것」(WP-2973).
        const completed = items.filter((i) => i.status === 'COMPLETED')
        const toCheck = items.filter((i) => i.status !== 'COMPLETED')
        return (
          <div className="space-y-6">
            {toCheck.length > 0 && (
              <section className="space-y-3">
                <h2 data-testid="mail-todo-done-head" className="text-sm font-semibold">
                  확인할 것 {toCheck.length}
                </h2>
                {/* 서버 정렬 그대로 — 「완료된 듯」 판정이 있으면 확인 카드, 아니면 자동 완료 카드 */}
                {toCheck.map((i) =>
                  i.likelyDoneKind ? (
                    <MailTodoLikelyDoneCard
                      key={i.id}
                      item={i}
                      kind={i.likelyDoneKind}
                      busy={confirmingIds.has(i.id) || keepingIds.has(i.id)}
                      onConfirm={() => confirmDone.mutate({ id: i.id, kind: i.likelyDoneKind ?? 'DONE' })}
                      onKeep={() => keepOpen.mutate(i.id)}
                    />
                  ) : (
                    <MailTodoDoneCard key={i.id} item={i} undoing={undoingIds.has(i.id)} onUndo={() => undo.mutate(i.id)} />
                  ),
                )}
              </section>
            )}
            {completed.length > 0 && (
              <section className="space-y-3">
                <h2 data-testid="mail-todo-completed-head" className="text-sm font-semibold">
                  직접 완료 {completed.length}
                </h2>
                {completed.map((i) => (
                  <MailTodoCompletedCard key={i.id} item={i} reopening={reopeningIds.has(i.id)} onReopen={() => reopen.mutate(i.id)} />
                ))}
              </section>
            )}
          </div>
        )
      },
    },
  }
  const cfg = tabs[tab]
  const query = cfg.query
  // 받은 적 없이 실패했거나 끊긴 안내 — 다시 시도 중에도 서버 사유·설정 단추를 잇는다(WP-2578·WP-3491). 탭마다 다른 쿼리라 탭을 키로 쓴다. 받아 둔 목록의 재조회 실패는 배너로만 알린다(WP-3491).
  const { paused, errorProps, bannerProps } = useMailListUnavailable(
    query,
    tab,
    '할 일 제안을 불러오지 못했습니다',
    '할 일 제안을 다시 불러오지 못했습니다',
  )
  const items = query.data?.items ?? []

  let body
  // 실패·끊김 안내를 로딩보다 먼저 본다 — 둘 다 쿼리가 pending 이라 안내·서버 사유가 스켈레톤으로 바뀌지 않게(WP-2578·WP-3491, 받은편지함과 같은 판정).
  if (errorProps) {
    body = <LoadErrorState {...errorProps} testId="mail-todo-error" />
  } else if (query.isPending) {
    body = (
      <div className="space-y-3" data-testid="mail-todo-loading">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  } else if (items.length === 0) {
    body = (
      <div data-testid="mail-todo-empty">
        <EmptyState icon={ListTodo} title={cfg.emptyTitle} description={cfg.emptyDescription} />
      </div>
    )
  } else {
    body = cfg.render(items)
  }

  return (
    <Page>
      <Page.Header title="할 일 제안" meta={<span className="text-xs text-muted-foreground">최근 14일 받은·보낸 메일</span>} />
      <Page.Body inset>
        {/* 계정 목록(사이드바)과 이 탭 목록이 끊긴 것을 읽는 자리(WP-3473·WP-3491) — 화면의 끊김 안내는 읽지 않는다. */}
        <MailPausedStatus paused={paused} />
        <div className="mx-auto w-full max-w-2xl space-y-4">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="suggested">제안 {suggestedQuery.data?.suggestedCount ?? ''}</TabsTrigger>
              <TabsTrigger value="accepted">담은 할 일 {suggestedQuery.data?.acceptedCount ?? ''}</TabsTrigger>
              <TabsTrigger value="done">완료 {suggestedQuery.data?.doneCount ?? ''}</TabsTrigger>
            </TabsList>
          </Tabs>
          {/* 본문 앞의 고정 자리 — 배너가 뜨고 사라져도 카드 노드가 그대로다. */}
          {bannerProps && <LoadErrorState {...bannerProps} variant="banner" className="px-4 py-3" testId="mail-todo-error" />}
          {body}
        </div>
        <MailTodoAcceptDialog
          item={acceptTarget}
          defaultProjectKey={suggestedQuery.data?.defaultProjectKey ?? null}
          open={acceptTarget !== null}
          onOpenChange={(v) => { if (!v) setAcceptTarget(null) }}
          // 담기 요청이 끝난 제안이 지금 열린 대상일 때만 닫는다 — 요청 중 취소하고 다른 제안을 연 대화상자를 앞 요청이 닫지 않게(WP-2392 리뷰 후속).
          onSettled={(id) => setAcceptTarget((cur) => (cur?.id === id ? null : cur))}
        />
      </Page.Body>
    </Page>
  )
}
