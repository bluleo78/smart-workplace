// WP-2877: AI 위임 작업 결과 안내 영역 — 보기·범위·빠른 필터·facet·AI별 상태 필터를 바꾸면 결과 건수를 한 번 낭독한다.
// 영역(ResultStatus)은 페이지에 늘 하나만 마운트하고, 여기서 보기별 {key, ready, text} 만 계산한다(연락처 목록과 같은 구조).
// 건수는 쿼리 관찰자를 두지 않고 각 보기가 채운 캐시 상태만 구독해 읽는다(리뷰 후속 #2830) — 관찰자를 두면 안 쓰는 보기의 캐시가
// 가비지 수집되지 않아(낡은 명단·여러 쪽 다시 받기) AI별 30초 갱신 타이머도 둘이 됐다. 요청·갱신은 보기의 쿼리만 한다.
import { hashKey, type QueryKey, type QueryState, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'

import type { AiAgentsResponse } from '@/api/aiAgents'
import type { AiTaskCounts } from '@/api/aiTasks'
import { ResultStatus } from '@/components/ResultStatus'
import { aiAgentsKeys } from '@/hooks/queries/useAiAgents'
import { aiTasksKeys } from '@/hooks/queries/useAiTasks'
import { parseRosterState, ROSTER_LABEL, rosterRows } from '@/lib/aiRoster'

import { aiTaskParams, QUICK_STATE_META } from './aiTaskParams'
import { aiAgentsResultText, aiIssuesResultText } from './aiTasksResultText'

type Value = { key: string; ready: boolean; text: string }

/**
 * 쿼리 캐시의 한 항목 상태와 신선도(staleTime 안)를 관찰자 없이 구독한다 — 조회를 일으키지 않고 캐시 수명(gc)에도 끼어들지 않는다.
 * 그 키의 이벤트에만 반응하고(다른 쿼리 갱신마다 다시 계산하지 않게), 상태 객체는 바뀔 때만 새로 생기므로 그대로 스냅샷으로 쓴다.
 */
function useCachedQueryState<T>(queryKey: QueryKey, staleTime: number): { state: QueryState<T> | undefined; fresh: boolean } {
  const client = useQueryClient()
  const hash = hashKey(queryKey)
  const subscribe = useCallback(
    (onChange: () => void) =>
      client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) onChange()
      }),
    [client, hash],
  )
  const state = useSyncExternalStore(subscribe, () => client.getQueryCache().get<T>(hash)?.state)
  // 신선도는 그 순간 시각으로 정해지므로 렌더 본문이 아니라 스냅샷(불리언)에서 계산한다 — 상태가 바뀌거나 다시 그릴 때마다 다시 본다.
  const fresh = useSyncExternalStore(subscribe, () => client.getQueryCache().get(hash)?.isStaleByTime(staleTime) === false)
  return { state, fresh }
}

/**
 * 지금 조건의 확정 값인가 — 이 키에 받은 데이터가 있고, 새로 받는 중이 아니며, 낡지 않았다(무효화 안 됨·staleTime 안).
 * 키가 바뀌면 새 키 항목엔 아직 데이터가 없어 이전 조건 값(보기의 자리채움)으로 읽지 않는다.
 * 낡은 항목이면 기다리는 이유: 보기가 곧 다시 받는데, 같은 키에선 한 번만 읽어 먼저 읽은 낡은 건수를 고쳐 읽지 못한다.
 * 신선 판정을 효과·타이머 순서가 아니라 시각으로 해야 보기의 재조회가 시작되기 전 렌더에서도 낡은 값을 거른다.
 * 첫 쪽 조회가 실패하면 데이터가 없어 읽지 않는다(오류 화면에서 건수를 읽지 않게).
 */
function settled({ state: q, fresh }: { state: QueryState<unknown> | undefined; fresh: boolean }): boolean {
  return q?.data !== undefined && q.fetchStatus === 'idle' && !q.isInvalidated && fresh
}

export function AiTasksResultStatus({ agents, scope }: { agents: boolean; scope: 'mine' | 'all' }) {
  const [params] = useSearchParams()
  const { list, counts, state } = useMemo(() => aiTaskParams(params), [params])
  const filter = parseRosterState(params.get('roster'))

  // 신선 기준은 앱 쿼리 기본 staleTime(보기의 쿼리들이 따로 정하지 않아 같은 값으로 재조회 여부를 정한다).
  const client = useQueryClient()
  const staleTime = Number(client.getDefaultOptions().queries?.staleTime ?? 0)
  // 보기(AiIssuesView·AiAgentsView)와 같은 쿼리 키 — useAiTasks(list)(기본 쪽 크기), useAiTaskCounts(counts), useAiAgents(scope).
  const listQ = useCachedQueryState(aiTasksKeys.list(list), staleTime)
  const countsQ = useCachedQueryState<AiTaskCounts>(aiTasksKeys.counts(counts), staleTime)
  const agentsQ = useCachedQueryState<AiAgentsResponse>(aiAgentsKeys.scope(scope === 'all' ? 'ALL' : 'MINE'), staleTime)

  let value: Value
  if (agents) {
    // AiAgentsView 의 shown.length 와 같은 계산 — 판정은 rosterRows 한 번, 필터는 대표 상태 일치.
    const ready = settled(agentsQ)
    const rows = ready && agentsQ.state?.data ? rosterRows(agentsQ.state.data.agents) : []
    const shown = filter ? rows.filter((r) => r.state === filter).length : rows.length
    value = {
      key: JSON.stringify(['agents', scope, filter]),
      ready,
      text: ready ? aiAgentsResultText(filter ? ROSTER_LABEL[filter] : null, shown) : '',
    }
  } else {
    // AiIssuesView 의 visibleCount 와 같은 값 — 칩이 켜졌으면 그 칩 건수, 아니면 미완료 all.
    // 건수와 목록 첫 쪽이 모두 지금 조건으로 확정됐을 때만 읽는다.
    const data = countsQ.state?.data
    const ready = settled(countsQ) && settled(listQ)
    const n = data ? (state ? data[QUICK_STATE_META[state].countKey] : data.all) : 0
    value = {
      key: JSON.stringify(['issues', list]),
      ready,
      text: ready ? aiIssuesResultText(state ? QUICK_STATE_META[state].label : null, n) : '',
    }
  }

  return <ResultStatus conditionKey={value.key} ready={value.ready} text={value.text} testId="ai-tasks-result-status" />
}
