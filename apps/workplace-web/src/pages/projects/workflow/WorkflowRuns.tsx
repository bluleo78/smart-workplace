// 워크플로우 탭 › 실행 — 목록 | 그래프 | 이동 기록 세 칸(WP-2237). 목록 머리는 글자 탭(진행 중·완료·전체)과 노드 칩, 다음 쪽(WP-2157).
// 고른 실행은 주소 `?run=<id>`, 노드 거르기는 `?node=` 로 둬 공유·뒤로 가기가 되게 한다. 탭은 화면 상태다(주소 아님).
// 좁은 폭(@3xl/runs 미만)은 한 칸씩 — 실행을 고르기 전에는 목록만, 고르면 목록을 숨기고 상세(그래프 위, 이동 기록 아래)만 보인다.
import { useQueryClient } from '@tanstack/react-query'
import { History, X } from 'lucide-react'
import { type UIEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { ResultStatus } from '@/components/ResultStatus'
import { Button } from '@/components/ui/button'
import { invalidateRunListAndCounts, useWorkflowRun, useWorkflowRunCounts, useWorkflowRuns } from '@/hooks/queries/useWorkflowRuns'
import { formatRelativeTime } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import { ACTIVE_RUN_STATUSES, RUN_STATUS_DOT, RUN_STATUS_LABEL } from '@/lib/workflow'
import { runDetailOpenedText, type RunFilters, type WorkflowRunItem } from '@/lib/workflowRuns'
import { useWorkflowVersion } from '@/lib/workflows'

import { assigneeLabel } from './assigneeLabel'
import { warmWorkflowGraph } from './graphWarm'
import { WorkflowRunDetail } from './WorkflowRunDetail'
import { runsNodeFromParam, workflowTabSearch } from './workflowView'

/** 목록 글자 탭 — 진행 중(ACTIVE)·완료·전체(WP-2157). 값이 곧 서버 status 라 ALL 만 상태 없음이다. 화면 상태다. */
type RunTab = 'ACTIVE' | 'COMPLETED' | 'ALL'

interface Props {
  workflowId: number
  projectKey: string
  activeVersionNo: number | null
  canManage: boolean
  /** 멈춘 실행에 조치를 할 수 있는 사람(프로젝트 구성원) — 실행 상세로 넘긴다. */
  canRecover: boolean
  meId: number
  /** 진행 중인 실행 수 — 버전별 activeRuns 합계(WorkflowTab 의 versions 조회). 탭 숫자는 byStatus 가 쓰고, 이 값은 실수 조회 실패 안내 판정에만 쓴다. 모르면 null. */
  runningCount: number | null
  /** 실행 수 조회 실패 — 다시 불러오기를 보인다. */
  runningFailed: boolean
  onRetryRunning: () => void
}

/** 실행 보기 세 칸 — 왼쪽 목록(글자 탭·노드 칩), 가운데 고른 실행의 그래프, 오른쪽 이동 기록. 실행을 고르기 전에는 가운데~오른쪽에 안내. */
export function WorkflowRuns({ workflowId, projectKey, activeVersionNo, canManage, canRecover, meId, runningCount, runningFailed, onRetryRunning }: Props) {
  const [params, setParams] = useSearchParams()
  const queryClient = useQueryClient()
  const runId = Number(params.get('run')) || null
  // 노드 거르기만 주소 `?node=`(서랍 「모두 보기」가 노드를 넘기고 공유·뒤로 가기가 되게; WP-2179).
  // 게시본 모델에 없는 키도 그대로 거른다 — 서버는 어떤 노드 키든 받으므로 모델을 기다리거나 버리지 않는다.
  const nodeFilter = runsNodeFromParam(params)
  // 노드를 거른 채 열면(서랍 「모두 보기」) 「전체」 탭으로 — 「진행 중」이면 그 노드를 떠난 실행이 빠져 「모두」가 아니다
  const [tab, setTab] = useState<RunTab>(() => (nodeFilter ? 'ALL' : 'ACTIVE'))
  // 게시본(활성 버전) 하나를 칩의 노드 이름과 그래프 예열이 함께 쓴다 — 칩이 없어도 읽는다(WP-2810).
  // 왜: 행을 누를 때 읽기 전용 캔버스가 dagre 배치(123ms)를 돌려 클릭 직후 화면이 멈췄다. 그 비용을 목록이 열려 있는 한가한 때로 옮긴다(recon).
  // WorkflowTab 이 같은 쿼리 키(workflowKeys.version)로 이미 읽었으면 캐시를 공유해 요청이 늘지 않는다. 게시본이 없으면(null) 묻지도 데우지도 않는다.
  const published = useWorkflowVersion(workflowId, activeVersionNo)
  const publishedYaml = published.data?.sourceYaml
  useEffect(() => {
    if (publishedYaml) return warmWorkflowGraph(publishedYaml)
  }, [publishedYaml])
  // 칩의 노드 이름을 게시본 모델에서 찾는다 — 없으면(모델에 없는 키·아직 불러오는 중) 키 글자 그대로.
  const nodeName = nodeFilter ? published.data?.model.nodes.find((n) => n.key === nodeFilter)?.name ?? nodeFilter : null
  const queryFilters: RunFilters = { node: nodeFilter ?? undefined, status: tab === 'ALL' ? undefined : tab }

  const runs = useWorkflowRuns(workflowId, queryFilters, true, 30, true)
  const counts = useWorkflowRunCounts(workflowId, true)
  const byStatus = counts.data?.byStatus
  const activeCount = byStatus ? ACTIVE_RUN_STATUSES.reduce((sum, st) => sum + byStatus[st], 0) : null
  const versionCountFailed = runningCount === null && runningFailed
  // 상세와 같은 쿼리 키라 요청이 늘지 않는다 — 열림 안내 문구(이슈 키)를 얻으려고 읽는다(WP-2053).
  const runQuery = useWorkflowRun(runId)
  const items = useMemo(() => runs.data?.pages.flatMap((p) => p.items) ?? [], [runs.data])
  // 빈 상태(WP-3114) — 실행 0건(아직 없음)과 필터 결과 0건(조건에 맞는)을 갈라 둔다.
  // counts 로딩·오류라 합계를 모를 때만 예전 규칙(글자 탭·노드 거르기)으로 돌아가 로딩 중 필터 문구가 달라지지 않게 한다.
  const total = byStatus ? Object.values(byStatus).reduce((sum, n) => sum + n, 0) : null
  const filtered = nodeFilter !== null || tab !== 'ALL'
  const noRuns = total === 0 || (total === null && !filtered)
  const emptyTitle = noRuns ? '아직 실행이 없습니다' : '조건에 맞는 실행이 없습니다'
  // 설명은 제목에 맞춰 한 문장 — 노드 거르기가 있을 때만 노드 풀기 조언을 덧붙인다(없으면 탭 조언만).
  const emptyDescription = noRuns
    ? '이 워크플로우에서 실행이 시작되면 여기에 모입니다.'
    : nodeFilter !== null
      ? '글자 탭을 「전체」로 바꾸거나 노드 거르기를 풀어 보세요.'
      : '글자 탭을 「전체」로 바꾸세요.'

  // 좁은 폭은 목록과 상세가 이 상자의 스크롤을 함께 쓴다 — 목록을 내린 채 실행을 열면 상세가 중간부터 보이므로 실행을 열면 처음으로 돌리고,
  // 목록으로 돌아오면 보던 자리를 되살린다(WP-3546 리뷰 후속). 내려간 화면이 비치지 않게 그리기 전(layout effect)에 한다.
  // 넓은 폭은 칸마다 따로 스크롤해 이 상자는 늘 0 이라 달라지지 않는다.
  const gridRef = useRef<HTMLDivElement>(null)
  const listScrollTop = useRef(0)
  useLayoutEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = runId === null ? listScrollTop.current : 0
  }, [runId])

  /** 목록이 보이는 동안 스크롤 자리를 적어 둔다 — 줄 누르기·브라우저 앞으로 가기 어느 길로 상세에 들어가도 돌아올 자리가 남는다. */
  function rememberListScroll(e: UIEvent<HTMLDivElement>) {
    if (runId === null) listScrollTop.current = e.currentTarget.scrollTop
  }

  /** 주소 검색값 하나를 바꾼다(push — 뒤로 가기가 이전 선택으로 돌아가게). */
  function setParam(name: string, value: string | null) {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (value === null) next.delete(name)
      else next.set(name, value)
      return next
    }, { replace: false })
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* WP-2157: 실행 수 조회 실패 — 숫자가 조용히 비지 않게 안내와 다시 불러오기를 둔다. 버전 기반 실행 수 실패가 먼저(겹치면 하나만). */}
      {(versionCountFailed || counts.isError) && (
        <span role="alert" className="block shrink-0 text-sm">
          실행 수를 불러오지 못했습니다. <Button variant="link" size="sm" onClick={versionCountFailed ? onRetryRunning : () => void counts.refetch()}>다시 불러오기</Button>
        </span>
      )}
      {/* WP-2053: 줄을 고르면 상세가 열렸음을 스크린리더에 알린다. 포커스는 옮기지 않는다(목록 탐색 유지). 영역은 늘 하나만 마운트.
          다른 워크플로우의 실행이면 상세가 그 안내(role=alert)를 보이므로 「열었습니다」는 알리지 않는다. */}
      <ResultStatus
        conditionKey={String(runId ?? '')} ready={runQuery.isSuccess && runQuery.data.run.workflowId === workflowId}
        text={runQuery.data ? runDetailOpenedText(runQuery.data.run.issueKey) : ''} testId="run-detail-status"
      />
      {/* 넓은 폭은 세 칸이 남은 높이를 채우고 칸마다 따로 스크롤한다. 좁은 폭은 한 칸씩 위아래로 쌓여 이 상자가 스크롤한다.
          auto-rows-max — 쌓인 행을 내용 높이로 둔다. 기본값(auto)이면 min-h-0 인 칸의 행이 내용보다 줄어 다음 칸이 겹치고, 높이가 남으면 행이 늘어나 칸 사이가 벌어진다(WP-3546). */}
      <div ref={gridRef} onScroll={rememberListScroll} data-testid="runs-grid" className="grid min-h-0 min-w-0 flex-1 auto-rows-max gap-4 overflow-y-auto @3xl/runs:grid-cols-[300px_minmax(0,1fr)_260px] @3xl/runs:grid-rows-[minmax(0,1fr)] @3xl/runs:gap-0 @3xl/runs:overflow-hidden">
        <div data-testid="runs-list-pane" className={cn('min-h-0 min-w-0 space-y-2 @3xl/runs:overflow-y-auto @3xl/runs:pr-4', runId !== null && 'hidden @3xl/runs:block')}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {([['ACTIVE', activeCount === null ? '진행 중' : `진행 중 ${activeCount}`],
              ['COMPLETED', byStatus ? `완료 ${byStatus.COMPLETED}` : '완료'],
              ['ALL', '전체']] as const).map(([key, text]) => (
              <button
                key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
                className={tab === key ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}
              >
                {text}
              </button>
            ))}
            {/* 노드 칩 — 서랍 「모두 보기」로 온 노드 거르기. ✕ 로 풀면 주소의 node 를 지운다(replace — 거르기 해제는 기록에 남기지 않는다). */}
            {nodeName !== null && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs">
                <span className="truncate">{`노드: ${nodeName}`}</span>
                <button
                  type="button" aria-label="노드 거르기 풀기" className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={() => setParams((p) => workflowTabSearch(p, { node: null }), { replace: true })}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </span>
            )}
          </div>
          {runs.isError ? (
            <p role="alert" className="text-sm">
              실행 목록을 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void invalidateRunListAndCounts(queryClient, workflowId)}>다시 불러오기</Button>
            </p>
          ) : runs.isPending ? (
            <p className="text-sm text-muted-foreground">실행을 불러오는 중…</p>
          ) : items.length === 0 ? (
            <EmptyState icon={History} title={emptyTitle} description={emptyDescription} grouped testId="runs-empty" className="gap-3 px-4 py-8" />
          ) : (
            <ul className="divide-y">
              {items.map((item) => (
                <RunRow key={item.runId} item={item} selected={item.runId === runId} onSelect={() => setParam('run', String(item.runId))} />
              ))}
            </ul>
          )}
          {runs.hasNextPage && (
            <Button size="sm" variant="outline" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>더 보기</Button>
          )}
        </div>
        {/* 고른 실행의 가운데(그래프)·오른쪽(이동 기록) 칸 — 없으면 두 칸을 합친 자리에 안내(좁은 폭은 목록만이라 숨긴다). */}
        {runId === null
          ? <p className="col-span-2 hidden text-sm text-muted-foreground @3xl/runs:block @3xl/runs:border-l @3xl/runs:px-4">실행을 고르면 여기에 상세가 보입니다.</p>
          // key=runId — 실행을 바꾸면 상세를 새로 마운트해 캔버스 맞춤(사용자가 만진 시야)·조치 창 같은 화면 상태가 이전 실행에서 이어지지 않게 한다
          : <WorkflowRunDetail key={runId} runId={runId} workflowId={workflowId} projectKey={projectKey} canManage={canManage} canRecover={canRecover} meId={meId} onBack={() => setParam('run', null)} />}
      </div>
    </div>
  )
}

/** 목록 한 줄(WP-2157) — 상태 점+제목, 아래 회색 메타(이슈 키·지금 노드·담당·머문 시간). 사람 차례는 메타가 주황. 줄 전체가 단추다. */
function RunRow({ item, selected, onSelect }: { item: WorkflowRunItem; selected: boolean; onSelect: () => void }) {
  const meta = [item.issueKey, item.currentNodeName ?? item.currentNode, assigneeLabel(item.assignees), formatRelativeTime(item.enteredAt)]
    .filter(Boolean).join(' · ')
  return (
    <li>
      <button
        type="button" aria-current={selected || undefined} onClick={onSelect}
        className={'block w-full space-y-0.5 border-l-2 px-3 py-2 text-left text-sm hover:bg-muted/50 ' + (selected ? 'border-primary bg-muted' : 'border-transparent')}
      >
        <span className="flex items-center gap-2">
          <span className={'size-2 shrink-0 rounded-full ' + RUN_STATUS_DOT[item.status]} aria-hidden="true" />
          <span className="sr-only">{RUN_STATUS_LABEL[item.status]}</span>
          <span className="min-w-0 truncate font-medium">{item.title}</span>
        </span>
        <span className={'block truncate text-xs ' + (item.status === 'WAITING' ? 'text-warning-text' : 'text-muted-foreground')}>{meta}</span>
      </button>
    </li>
  )
}
