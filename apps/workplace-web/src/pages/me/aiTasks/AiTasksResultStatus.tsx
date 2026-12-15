// WP-2877: AI 위임 작업 결과 안내 영역 — 보기·범위·빠른 필터·facet·AI별 상태 필터를 바꾸면 결과 건수를 한 번 낭독한다.
// 영역(ResultStatus)은 페이지에 늘 하나만 마운트하고, 여기서 보기별 {key, ready, text} 만 계산한다(연락처 목록과 같은 구조).
// 건수는 각 보기와 같은 쿼리 키로 불러 캐시를 공유하고(중복 요청 없음), 안 쓰는 보기 쪽 조회는 enabled: false 로 끈다.
// 꺼진 관찰자도 그 캐시 항목을 붙잡아 두지만(가비지 수집 안 됨), 키가 보기·범위별 몇 개뿐이라 받아들인다.
import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'

import { ResultStatus } from '@/components/ResultStatus'
import { useAiAgents } from '@/hooks/queries/useAiAgents'
import { useAiTaskCounts, useAiTasks } from '@/hooks/queries/useAiTasks'
import { parseRosterState, ROSTER_LABEL, rosterRows } from '@/lib/aiRoster'
import { failedWithoutData } from '@/lib/queryFailure'

import { aiTaskParams, QUICK_STATE_META } from './aiTaskParams'
import { aiAgentsResultText, aiIssuesResultText } from './aiTasksResultText'

type Value = { key: string; ready: boolean; text: string }

/**
 * 지금 조건의 확정 값인가 — 데이터가 있고, 이전 조건의 자리채움이 아니고, 새로 받는 중도 아니다.
 * 새로 받는 중이면 기다리는 이유: 캐시에서 바로 온 낡은 값을 읽으면 같은 키에선 한 번만 읽어 고쳐 읽지 못한다.
 */
function settled(q: { data: unknown; isPlaceholderData: boolean; isFetching: boolean }): boolean {
  return q.data !== undefined && !q.isPlaceholderData && !q.isFetching
}

export function AiTasksResultStatus({ agents, scope }: { agents: boolean; scope: 'mine' | 'all' }) {
  const [params] = useSearchParams()
  const { list, counts, state } = useMemo(() => aiTaskParams(params), [params])
  const filter = parseRosterState(params.get('roster'))

  // 목록도 AiIssuesView 와 같은 인자로 불러 캐시를 공유한다(추가 요청 없음) — 목록 첫 페이지가 실패해 오류 화면이 보일 땐 읽지 않기 위해서.
  const listQuery = useAiTasks(list, 30, { enabled: !agents })
  const countsQuery = useAiTaskCounts(counts, { enabled: !agents })
  const agentsQuery = useAiAgents(scope === 'all' ? 'ALL' : 'MINE', { enabled: agents })

  let value: Value
  if (agents) {
    // AiAgentsView 의 shown.length 와 같은 계산 — 판정은 rosterRows 한 번, 필터는 대표 상태 일치.
    const ready = settled(agentsQuery)
    const rows = ready && agentsQuery.data ? rosterRows(agentsQuery.data.agents) : []
    const shown = filter ? rows.filter((r) => r.state === filter).length : rows.length
    value = {
      key: JSON.stringify(['agents', scope, filter]),
      ready,
      text: ready ? aiAgentsResultText(filter ? ROSTER_LABEL[filter] : null, shown) : '',
    }
  } else {
    // AiIssuesView 의 visibleCount 와 같은 값 — 칩이 켜졌으면 그 칩 건수, 아니면 미완료 all.
    // 건수가 현재 조건 값이고, 목록도 현재 조건으로 받았으며(아직 로딩 중이거나 자리채움이면 아님), 첫 페이지 실패(오류 화면)가 아닐 때만 읽는다.
    const data = countsQuery.data
    const ready = settled(countsQuery) && settled(listQuery) && !failedWithoutData(listQuery)
    const n = data ? (state ? data[QUICK_STATE_META[state].countKey] : data.all) : 0
    value = {
      key: JSON.stringify(['issues', list]),
      ready,
      text: ready ? aiIssuesResultText(state ? QUICK_STATE_META[state].label : null, n) : '',
    }
  }

  return <ResultStatus conditionKey={value.key} ready={value.ready} text={value.text} testId="ai-tasks-result-status" />
}
