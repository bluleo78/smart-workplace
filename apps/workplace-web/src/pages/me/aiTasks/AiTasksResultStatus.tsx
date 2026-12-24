// WP-2877: AI 위임 작업 결과 안내 영역 — 보기·범위·빠른 필터·facet·AI별 상태 필터를 바꾸면 결과 건수를 한 번 낭독한다.
// 영역(ResultStatus)은 페이지에 늘 하나만 마운트하고, 여기서 보기별 {key, ready, text} 만 계산한다(연락처 목록과 같은 구조).
// 건수는 쿼리 관찰자를 두지 않고 각 보기가 채운 캐시 상태만 구독해 읽는다(리뷰 후속 #2830) — 관찰자를 두면 안 쓰는 보기의 캐시가
// 가비지 수집되지 않아(낡은 명단·여러 쪽 다시 받기) AI별 30초 갱신 타이머도 둘이 됐다. 요청·갱신은 보기의 쿼리만 한다.
import { hashKey, notifyManager, type QueryKey, type QueryState, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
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
  // 다른 컴포넌트(보기의 useQuery)가 렌더 중 캐시 항목을 만들면 'added' 이벤트가 그 렌더 안에서 동기로 오므로, onChange 를 그대로 부르면
  // 렌더 중 다른 컴포넌트를 갱신한다는 React 경고가 난다(WP-3089). TanStack useBaseQuery 처럼 notifyManager.batchCalls 로 렌더 밖으로 미룬다.
  const subscribe = useCallback(
    (onChange: () => void) => {
      const notify = notifyManager.batchCalls(onChange)
      return client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) notify()
      })
    },
    [client, hash],
  )
  const state = useSyncExternalStore(subscribe, () => client.getQueryCache().get<T>(hash)?.state)
  // 신선도는 그 순간 시각으로 정해지므로 렌더 본문이 아니라 스냅샷(불리언)에서 계산한다 — 상태가 바뀌거나 다시 그릴 때마다 다시 본다.
  const fresh = useSyncExternalStore(subscribe, () => client.getQueryCache().get(hash)?.isStaleByTime(staleTime) === false)
  return { state, fresh }
}

/** 기다리는 다시 받기 — 그 항목의 데이터·오류 갱신 시각이 이 값과 달라지면 다시 받기가 끝난 것이다(항목이 새로 만들어져도 시각이 달라 기다림이 풀린다). */
type Refetch = { data: number; error: number }

/**
 * 지금 조건의 확정 값인가 — 이 키에 받은 데이터가 있고, 새로 받는 중이 아니며, 무효화되지 않았다.
 * 키가 바뀌면 새 키 항목엔 아직 데이터가 없어 이전 조건 값(보기의 자리채움)으로 읽지 않는다.
 * 키나 보기가 막 바뀐 순간 항목이 낡았으면(staleTime 넘김) 보기의 관찰자가 붙으며 다시 받으므로 그 다시 받기가 끝날 때까지 기다린다 —
 * 같은 키에선 소리 내어 한 번만 읽고 그 뒤 문구는 소리 없이 바뀌어, 먼저 읽은 낡은 건수를 고쳐 읽지 못한다. 키가 그대로인 항목(칩만 바꿀 때의 건수, AI별 상태 필터의 명단)은
 * 이미 붙은 관찰자가 다시 받지 않으니 낡았어도 기다리지 않는다(리뷰 후속 #2831). 다시 받기가 실패해도(오류 갱신) 기다림을 끝낸다.
 * 키가 막 바뀐 순간 판정과 보기 관찰자의 재조회 판정은 시각이 몇 ms 다를 수 있어, staleTime 경계 바로 앞 항목은 옛 값을 읽을 수 있다(받아들임 —
 * 여유를 두면 다시 받지 않는 항목을 영영 기다린다).
 * 첫 쪽 조회가 실패하면 데이터가 없어 읽지 않는다(오류 화면에서 건수를 읽지 않게).
 */
function useSettled<T>(queryKey: QueryKey, staleTime: number, active: boolean): { state: QueryState<T> | undefined; ready: boolean } {
  const { state, fresh } = useCachedQueryState<T>(queryKey, staleTime)
  // 보고 있는 키(보기가 아니면 null)와 그 키로 바뀐 순간 기다리기로 한 다시 받기 — 키·보기가 바뀐 렌더에서 한 번 정한다(렌더 중 파생 상태 갱신).
  const id = active ? hashKey(queryKey) : null
  const [mark, setMark] = useState<{ id: string | null; wait: Refetch | null }>({ id: null, wait: null })
  let wait = mark.wait
  if (mark.id !== id) {
    wait = id !== null && state?.data !== undefined && !fresh ? { data: state.dataUpdatedAt, error: state.errorUpdatedAt } : null
    setMark({ id, wait })
  }
  const waiting = wait !== null && state?.dataUpdatedAt === wait.data && state.errorUpdatedAt === wait.error
  const ready = active && state?.data !== undefined && state.fetchStatus === 'idle' && !state.isInvalidated && !waiting
  return { state, ready }
}

export function AiTasksResultStatus({ agents, scope }: { agents: boolean; scope: 'mine' | 'all' }) {
  const [params] = useSearchParams()
  const { list, counts, state } = useMemo(() => aiTaskParams(params), [params])
  const filter = parseRosterState(params.get('roster'))

  // 신선 기준은 앱 쿼리 기본 staleTime(보기의 쿼리들이 따로 정하지 않아 같은 값으로 재조회 여부를 정한다).
  const client = useQueryClient()
  const staleTime = Number(client.getDefaultOptions().queries?.staleTime ?? 0)
  // 보기(AiIssuesView·AiAgentsView)와 같은 쿼리 키 — useAiTasks(list)(기본 쪽 크기), useAiTaskCounts(counts), useAiAgents(scope).
  const listQ = useSettled(aiTasksKeys.list(list), staleTime, !agents)
  const countsQ = useSettled<AiTaskCounts>(aiTasksKeys.counts(counts), staleTime, !agents)
  const agentsQ = useSettled<AiAgentsResponse>(aiAgentsKeys.scope(scope === 'all' ? 'ALL' : 'MINE'), staleTime, agents)

  let value: Value
  if (agents) {
    // AiAgentsView 의 shown.length 와 같은 계산 — 판정은 rosterRows 한 번, 필터는 대표 상태 일치.
    const ready = agentsQ.ready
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
    const ready = countsQ.ready && listQ.ready
    const n = data ? (state ? data[QUICK_STATE_META[state].countKey] : data.all) : 0
    value = {
      key: JSON.stringify(['issues', list]),
      ready,
      text: ready ? aiIssuesResultText(state ? QUICK_STATE_META[state].label : null, n) : '',
    }
  }

  return <ResultStatus conditionKey={value.key} ready={value.ready} text={value.text} testId="ai-tasks-result-status" />
}
