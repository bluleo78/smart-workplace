// 메일 할 일 제안 화면(WP-2392) — 최근 14일 메일에서 뽑은 할 일을 종류별로 묶어 보이고, 「할 일 아님」으로 걸러내거나 담는다.
// 탭은 URL tab 파라미터(없음 = 제안, accepted = 담은 할 일). 「담기」는 대화상자(MailTodoAcceptDialog)로 연다.
import { ListTodo } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { groupMailTodos, sameMailCounts } from '@/lib/mailTodo'
import type { MailTodoSuggestion } from '@/types/mailTodo'

import { useDismissingMailTodoIds, useDismissMailTodo, useMailTodos } from '../../hooks/queries/useMailTodos'
import { MailTodoAcceptDialog } from './MailTodoAcceptDialog'
import { MailTodoCard } from './MailTodoCard'

/** 할 일 제안 — 제목·부제·탭 + 가운데 칼럼 목록(제안 목록은 내 전체 계정 기준이라 계정 prop 이 없다). */
export function MailTodoPage() {
  const [params, setParams] = useSearchParams()
  const accepted = params.get('tab') === 'accepted'
  const suggestedQuery = useMailTodos('SUGGESTED')
  // 담은 목록은 그 탭을 볼 때만 받는다(탭 숫자도 받은 뒤에 보인다).
  const acceptedQuery = useMailTodos('ACCEPTED', { enabled: accepted })
  const query = accepted ? acceptedQuery : suggestedQuery
  const dismiss = useDismissMailTodo()
  // 「할 일 아님」 진행 중인 카드 id 집합 — 여러 카드를 동시에 눌러도 각각 연타를 막는다.
  const dismissingIds = useDismissingMailTodoIds()
  // 담기 대상 — 있으면 담기 대화상자가 열려 있다.
  const [acceptTarget, setAcceptTarget] = useState<MailTodoSuggestion | null>(null)

  const setTab = (tab: string) => {
    const next = new URLSearchParams(params)
    if (tab === 'accepted') next.set('tab', 'accepted')
    else next.delete('tab')
    setParams(next)
  }

  const suggestedItems = suggestedQuery.data?.items ?? []
  const counts = sameMailCounts(suggestedItems)
  const items = query.data?.items ?? []

  let body
  if (query.isPending) {
    body = (
      <div className="space-y-3" data-testid="mail-todo-loading">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  } else if (query.isError && !query.data) {
    body = <LoadErrorState title="할 일 제안을 불러오지 못했습니다" queries={[query]} testId="mail-todo-error" />
  } else if (items.length === 0) {
    body = (
      <div data-testid="mail-todo-empty">
        <EmptyState
          icon={ListTodo}
          title={accepted ? '담은 할 일 없음' : '새 할 일 제안 없음'}
          description={accepted ? undefined : '최근 14일 메일 기준'}
        />
      </div>
    )
  } else if (accepted) {
    body = (
      <div className="space-y-3">
        {items.map((i) => (
          <MailTodoCard key={i.id} item={i} />
        ))}
      </div>
    )
  } else {
    body = (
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
                onDismiss={() => dismiss.mutate(i.id)}
                onAccept={() => setAcceptTarget(i)}
              />
            ))}
          </section>
        ))}
      </div>
    )
  }

  return (
    <Page>
      <Page.Header title="할 일 제안" meta={<span className="text-xs text-muted-foreground">최근 14일 받은·보낸 메일</span>} />
      <Page.Body inset>
        <div className="mx-auto w-full max-w-2xl space-y-4">
          <Tabs value={accepted ? 'accepted' : 'suggested'} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="suggested">제안 {suggestedQuery.data?.suggestedCount ?? ''}</TabsTrigger>
              <TabsTrigger value="accepted">담은 할 일 {acceptedQuery.data ? acceptedQuery.data.items.length : ''}</TabsTrigger>
            </TabsList>
          </Tabs>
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
