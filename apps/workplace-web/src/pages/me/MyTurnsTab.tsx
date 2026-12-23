// 내 작업 「내 차례」 탭(WP-1991) — 모든 프로젝트에서 내가 담당인 사람 노드를 오래 기다린 순으로 모아 보이고,
// 줄을 고르면 오른쪽(좁은 화면에서는 목록 아래) 패널에서 넘겨받은 내용을 보며 결과를 골라 바로 넘긴다.
// 줄을 고르기 전에는 그 자리에 「줄을 고르면 …」 안내를 보인다(WP-2050) — 빈 칸이면 무엇을 해야 할지 몰랐다.
// 왜: 흩어진 프로젝트를 돌지 않고 한곳에서 답하게 한다. 넘기면 목록 쪽이 다시 읽혀 그 줄이 빠지고, 패널 자리는 다시 안내로 돌아간다.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { MENU_ORIGIN_ATTR } from '@/components/overlay/useMenuFocusReturn'
import { ResultStatus } from '@/components/ResultStatus'
import { useMyWorkflowTurns } from '@/hooks/queries/useWorkflowRuns'
import { useAuth } from '@/hooks/useAuth'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusRow } from '@/hooks/useListFocusRescue'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { issueChatPath } from '@/lib/agentWork'
import { issuePath } from '@/lib/appUrl'
import { formatRelativeTime } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import { type MyWorkflowTurn, turnDetailOpenedText } from '@/lib/workflowRuns'
import { IssueWorkflowBanner } from '@/pages/projects/components/IssueWorkflowBanner'
import { RETURN_FOCUS_RING_CLASS, useIssueReturnFocus } from '@/pages/projects/hooks/useIssueReturnFocus'

/** 고른 줄의 패널 — 넘겨받은 내용(넘긴 사람·질문, 없으면 생략)과 결과 고르기 배너. 제목을 이름으로 가진 영역(region)이라 스크린리더가 상세 범위를 안다(WP-2053). */
function TurnPanel({ turn, meId, settleList }: { turn: MyWorkflowTurn; meId: number; settleList: () => Promise<unknown> }) {
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  // WP-2055 리뷰 후속: 넘겨서 배너가 물러나면 먼저 목록 재조회가 끝나기를 기다린다 — 이 줄이 빠지면 MyTurnsTab 의 「고른 줄이 빠짐」 효과가
  // 첫 줄로 옮기고 이 패널은 사라지므로 여기서는 아무것도 하지 않는다(제목 → 첫 줄로 두 번 옮겨 두 번 읽히지 않게).
  // 재조회가 실패했거나 줄이 남아 패널이 그대로면 그때만 제목으로 옮긴다(초점이 body 에 남지 않게). 제목은 초점 받는 동안만 tabindex=-1(focusRow).
  const onLeave = useCallback(() => {
    void settleList().finally(() =>
      setTimeout(() => {
        const heading = headingRef.current
        if (heading?.isConnected && focusLostOrDetached()) focusRow(heading)
      }, 0),
    )
  }, [settleList])
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-md border p-3 text-sm"
      data-testid="my-turn-panel"
      {...{ [MENU_ORIGIN_ATTR]: turn.issueKey }}
    >
      <h2 ref={headingRef} id={headingId} className="font-medium text-sm">{`${turn.issueKey} ${turn.title}`}</h2>
      {turn.handedBy && <p className="text-muted-foreground">{`${turn.handedBy.name} 님이 넘김`}</p>}
      {turn.question && <p>{`「${turn.question}」`}</p>}
      {/* 질문 대기(WP-2093) — 결과 단추 대신 이슈 챗에서 답한다(배너는 질문 경로 노드를 그리지 않는다). */}
      {turn.asking && (
        <Link to={issueChatPath(turn.projectKey, turn.issueNumber)} data-row-title="" className="inline-block text-primary hover:underline">
          챗에서 답하기
        </Link>
      )}
      <IssueWorkflowBanner issueId={turn.issueId} projectKey={turn.projectKey} issueNumber={turn.issueNumber} meId={meId} onLeave={onLeave} hideQuestionAndChatLink />
    </section>
  )
}

export function MyTurnsTab() {
  const { user } = useAuth()
  const turns = useMyWorkflowTurns()
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const items = turns.data ?? []
  // 패널이 기다릴 목록 재조회 — 넘기기가 이미 무효화해 도는 조회에 합류한다(새 요청을 따로 보내지 않음).
  const refetchTurns = turns.refetch
  const settleList = useCallback(() => refetchTurns({ cancelRefetch: false }), [refetchTurns])
  // 고른 실행이 새 목록에 없으면(넘겨서 빠졌다) 선택을 푼다 — 상태를 따로 지우지 않고 파생해 깜빡임이 없다.
  const selected = items.find((t) => t.runId === selectedId) ?? null
  // WP-2055: 고른 줄이 목록에서 빠지면(넘겨서) 눌렀던 단추가 사라져 초점이 body 로 떨어진다 — 첫 줄 단추로, 목록이 비면 빈 상태로 옮긴다.
  // 줄을 고르지 않은 채 다른 줄이 빠지는 재조회에는 끼어들지 않도록, 직전 렌더에 고른 줄이 있었고 지금 없을 때만 처리한다.
  const listRef = useRef<HTMLUListElement>(null)
  const emptyRef = useRef<HTMLDivElement>(null)
  const hadSelectedRef = useRef(false)
  const hasSelected = selected !== null
  useEffect(() => {
    if (hadSelectedRef.current && !hasSelected) {
      // 초점을 잃었을 때(없음·body·연결 끊김)만 옮긴다 — 주기 재조회(WP-2042)로 남이 옮겨 빠진 때 사용자가 다른 곳(검색창 등)에 있으면 건드리지 않는다.
      // 지워진 요소가 커밋 직후 activeElement 로 남을 수 있어 연결이 끊긴 것도 잃은 것으로 본다(useListFocusRescue 와 같다).
      // 목록 안의 다른 줄에 있는 사용자는 옮기지 않는다 — 내가 넘긴 경우 눌렀던 단추는 body·연결 끊김으로 이미 잃은 상태다.
      if (focusLostOrDetached()) {
        if (items.length === 0) {
          if (emptyRef.current) focusRow(emptyRef.current)
        } else listRef.current?.querySelector('button')?.focus()
      }
    }
    hadSelectedRef.current = hasSelected
    // items 는 길이만 쓰므로 길이로 의존한다 — 목록 객체가 바뀔 때마다 돌 필요가 없다.
  }, [hasSelected, items.length])

  // 상세를 닫고 돌아오면 그 줄의 「열기」에 초점을 돌린다(WP-3283). 목록이 비어 돌아오면 빈 상태를 감싼 칸에 준다.
  const isMobile = useIsMobile()
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const setEmptyEl = useCallback((el: HTMLDivElement | null) => {
    emptyRef.current = el
    setRootEl(el)
  }, [setRootEl])
  const returnFocus = useIssueReturnFocus({
    root: rootEl,
    settled: turns.data != null && !turns.isFetching,
    enabled: !isMobile,
  })

  if (turns.isPending) return <p className="text-sm text-muted-foreground">불러오는 중…</p>
  // 목록이 아직 없을 때만 전체 오류 — 주기 재조회(WP-2042)가 한 번 실패해도 v5 는 옛 data 를 두고 status 만 error 로 바꾸므로,
  // 그때 목록·열어 둔 패널을 오류 문구로 갈아치우지 않고 받아 둔 목록을 지킨다.
  if (turns.isError && !turns.data) return <p className="text-sm text-destructive">내 차례를 불러오지 못했습니다</p>
  if (items.length === 0) {
    // WP-2055: EmptyState 는 고치지 않고 감싼 요소가 초점을 받는다(보이는 문구 추가 없음).
    return (
      <div ref={setEmptyEl} className={RETURN_FOCUS_RING_CLASS}>
        <EmptyState title="지금 내 차례인 일이 없습니다" description="워크플로우가 나에게 넘긴 일이 여기에 모입니다" />
      </div>
    )
  }

  return (
    <div
      ref={setRootEl}
      className={cn('grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]', RETURN_FOCUS_RING_CLASS)}
      onClickCapture={returnFocus.onClickCapture}
    >
      {/* WP-2053: 줄을 고르면 상세가 열렸음을 스크린리더에 알린다(포커스는 옮기지 않음). 영역은 늘 하나만 마운트. */}
      <ResultStatus
        conditionKey={String(selected?.runId ?? '')} ready={selected !== null && user != null}
        text={selected ? turnDetailOpenedText(selected.issueKey) : ''} testId="my-turn-status"
      />
      <ul ref={listRef} className="divide-y rounded-md border" data-testid="my-turn-list">
        {items.map((t) => (
            <li
              key={t.runId}
              data-testid={`my-turn-row-${t.runId}`}
              {...{ [MENU_ORIGIN_ATTR]: t.issueKey }}
              className={`flex items-start gap-2 p-3 ${t.runId === selected?.runId ? 'bg-muted' : ''}`}
            >
              <button type="button" className="min-w-0 flex-1 space-y-0.5 text-left text-sm" onClick={() => setSelectedId(t.runId)}>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{t.issueKey}</span>
                  <span className="truncate font-medium">{t.title}</span>
                </span>
                <span className="block text-xs text-muted-foreground">{`${t.workflowName} · ${t.nodeName ?? t.nodeKey}`}</span>
                {t.question && <span className="block text-xs">{t.question}</span>}
                <span className="block text-xs text-muted-foreground">{formatRelativeTime(t.enteredAt)}</span>
              </button>
              {/* 질문 대기는 이슈를 챗이 열린 채로 연다(WP-2093) — 답이 챗 글이라 바로 쓰게 한다. */}
              {t.asking ? (
                <Link to={issueChatPath(t.projectKey, t.issueNumber)} data-row-title="" className="shrink-0 text-xs text-primary hover:underline">
                  챗에서 답하기
                </Link>
              ) : (
                <Link to={issuePath(t.projectKey, t.issueNumber)} data-row-title="" className="shrink-0 text-xs text-primary hover:underline">
                  열기
                </Link>
              )}
            </li>
          ))}
      </ul>
      {/* WP-2050: 고른 줄이 없으면 빈 칸 대신 안내 — 줄을 누르면 여기서 바로 답할 수 있다는 걸 알린다(실행 탭의 빈 상세와 같은 모양·톤, 문구는 이 탭에 맞춤). */}
      {/* 로그인 정보가 아직 없으면 패널을 못 그리니 빈 칸 대신 안내를 둔다. */}
      {selected && user
        ? <TurnPanel key={selected.runId} turn={selected} meId={user.id} settleList={settleList} />
        : <p className="text-sm text-muted-foreground" data-testid="my-turn-empty-detail">줄을 고르면 여기에서 넘겨받은 내용을 보고 바로 결과를 고를 수 있습니다.</p>}
    </div>
  )
}
