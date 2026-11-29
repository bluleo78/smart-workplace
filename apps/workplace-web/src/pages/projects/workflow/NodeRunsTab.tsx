import { Link, useSearchParams } from 'react-router-dom'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useWorkflowNodeVisits } from '@/hooks/queries/useWorkflowNodeVisits'
import { useWorkflowRuns } from '@/hooks/queries/useWorkflowRuns'
import { useMinuteNow } from '@/hooks/useMinuteNow'
import { formatRelativeTime } from '@/lib/formatters'
import { RUN_STATUS_LABEL, RUN_STATUS_TONE } from '@/lib/workflow'

import { formatStay } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { workflowTabSearch } from './workflowView'

/** 각 구역에 보일 최대 줄 수 */
const MAX_ROWS = 5

const ROW = 'flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border p-2 text-sm hover:bg-muted/50'

/**
 * 노드 서랍 「실행」 탭(WP-2179, 옛 NodeRecentRuns 대체) — 「진행 중」(지금 이 노드에 있는 실행)과 「최근」(이 노드를 떠난 방문) 각 최대 5줄,
 * 아래에 이 노드로 거른 실행 보기로 가는 「모두 보기」. 줄을 누르면 실행 보기에서 그 실행의 상세가 열린다.
 * enabled 는 탭이 열렸을 때만 true — 열기 전엔 묻지 않는다.
 */
export function NodeRunsTab({ workflowId, nodeKey, enabled }: { workflowId: number; nodeKey: string; enabled: boolean }) {
  // 링크는 지금 주소(?workflow= 등)를 지키고 view·run·node 만 바꾼다 — 보기 전환과 같은 조립 함수
  const [current] = useSearchParams()
  const runsSearch = (runId?: number) =>
    '?' + workflowTabSearch(current, { view: 'runs', run: runId === undefined ? null : String(runId), node: nodeKey }).toString()
  // 「진행 중」은 ACTIVE 묶음만 — 취소·완료된 실행도 current_node 를 남겨 node 만으로 거르면 섞인다
  // 보이는 줄 수(MAX_ROWS)만 묻는다
  const active = useWorkflowRuns(workflowId, { node: nodeKey, status: 'ACTIVE' }, enabled, MAX_ROWS)
  const visits = useWorkflowNodeVisits(workflowId, nodeKey, enabled)
  const activeItems = (active.data?.pages.flatMap((p) => p.items) ?? []).slice(0, MAX_ROWS)
  // 「N분째」 기준 시각 — 1분마다 갱신되는 시각과 목록을 읽어 온 시각 중 늦은 쪽(탭을 열어 둔 채 시간이 흘러도 머문 시간이 늘게)
  // 1분마다(탭에 돌아올 때도) 바뀌는 시각이라 「N분째」가 목록을 다시 읽을 때만 바뀌어 멈춰 보이지 않는다(WP-2179 리뷰). 탭이 닫히면 멈춘다
  const ticked = useMinuteNow(enabled ? 'minute' : null).now.getTime()
  const now = Math.max(ticked, active.dataUpdatedAt)

  return (
    <div className="[&>section:first-child]:border-t-0">
      <DrawerSection title="진행 중">
        {active.isError ? (
          <p role="alert" className="text-sm">
            실행을 불러오지 못했습니다. <Button variant="link" size="sm" className="pointer-coarse:h-10" onClick={() => void active.refetch()}>다시 시도</Button>
          </p>
        ) : active.isPending ? (
          <p className="text-sm text-muted-foreground">불러오는 중…</p>
        ) : activeItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">없음</p>
        ) : (
          <ul className="space-y-1">
            {activeItems.map((item) => (
              <li key={item.runId}>
                <Link to={{ search: runsSearch(item.runId) }} className={ROW}>
                  <span className="font-medium">{item.issueKey}</span>
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <Badge variant="outline" className={RUN_STATUS_TONE[item.status]}>{RUN_STATUS_LABEL[item.status]}</Badge>
                  <span className="text-xs text-muted-foreground">{formatStay(now - new Date(item.enteredAt).getTime())}째</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DrawerSection>
      <DrawerSection title="최근">
        {visits.isError ? (
          <p role="alert" className="text-sm">
            방문을 불러오지 못했습니다. <Button variant="link" size="sm" className="pointer-coarse:h-10" onClick={() => void visits.refetch()}>다시 시도</Button>
          </p>
        ) : visits.isPending ? (
          <p className="text-sm text-muted-foreground">불러오는 중…</p>
        ) : visits.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">없음</p>
        ) : (
          <ul className="space-y-1">
            {visits.data.map((v) => (
              <li key={`${v.runId}-${v.enteredAt}`}>
                <Link to={{ search: runsSearch(v.runId) }} className={ROW}>
                  <span className="font-medium">{v.issueKey}</span>
                  <span className="min-w-0 flex-1 truncate">{v.title}</span>
                  {/* 결과 이름이 없으면 글자를 내지 않는다 — 영어 키·기본 이름을 화면에 내지 않기 위해 */}
                  {v.outcomeName?.trim() && <span className="font-medium">{v.outcomeName}</span>}
                  <span className="text-xs text-muted-foreground">
                    {formatStay(new Date(v.leftAt).getTime() - new Date(v.enteredAt).getTime())} · {formatRelativeTime(v.leftAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link to={{ search: runsSearch() }} className="inline-flex min-h-10 items-center text-sm underline underline-offset-2">모두 보기</Link>
      </DrawerSection>
    </div>
  )
}
