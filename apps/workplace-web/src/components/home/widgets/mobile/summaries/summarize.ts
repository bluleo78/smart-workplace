// 모바일 요약 컴포넌트 공용 헬퍼(WP-142) — 요약마다 반복되던 "로딩이면 스켈레톤, 오류면 실패 문구" 분기와
// 캘린더 요약 2종(카탈로그·오늘 일정)의 다음 일정 계산을 한곳에 둔다. 훅 호출은 각 요약 컴포넌트 최상단에 그대로 두고
// (훅 규칙), 이 헬퍼는 그 결과만 받는다.
import type { FetchStatus } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'

import { useVisibleCalendarEvents } from '@/hooks/queries/useVisibleCalendarEvents'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { eventsInRange, resolveCalendarRange } from '@/lib/calendarRange'
import { pausedWithoutData } from '@/lib/queryFailure'

import type { MobileSummaryData } from '../types'
import { Muted } from './Muted'
import { pickNextEvent } from './summaryLogic'

/** 로딩·오류 판정에 쓰는 쿼리 상태(TanStack Query 결과의 부분집합). 조건부 쿼리는 호출부가 이 모양으로 맞춰 넘긴다. */
export interface SummaryQueryState {
  isLoading: boolean
  isError: boolean
  /** 받기 전에 끊겨 멈췄는지(WP-3565) — 쿼리 결과를 그대로 넘기면 아래 필드로 판정한다. 여러 조회를 묶었거나 끊김을 보지 않을 때만 직접 준다. */
  paused?: boolean
  fetchStatus?: FetchStatus
  data?: unknown
  isPlaceholderData?: boolean
}

/** 받기 전에 연결이 끊겨 멈춘 요약 한 줄(WP-3565). */
const PAUSED_SUMMARY: MobileSummaryData = { status: 'ready', text: createElement(Muted, null, LIST_PAUSED_LABEL) }

/** 받기 전에 끊겨 멈췄는지 — paused 도 fetchStatus 도 없는 상태(기준일 대기 등)는 끊김을 보지 않는다. */
function isPaused({ paused, data, isPlaceholderData, fetchStatus }: SummaryQueryState): boolean {
  return paused ?? (fetchStatus !== undefined && pausedWithoutData({ data, isPlaceholderData, fetchStatus }))
}

/**
 * 요약 렌더 공통 틀 — 하나라도 받기 전에 끊겨 멈췄으면 끊김 문구, 로딩 중이면 loading, 실패면 error, 모두 아니면 build() 결과.
 * 멈춘 조회는 로딩도 실패도 아니라 그냥 두면 「프로젝트 없음」처럼 없다고 말한다(WP-3565). 함께 기다리는 것(기준일)도 끊기면
 * 끝나지 않으므로 로딩보다 먼저 본다.
 * 로딩을 오류보다 먼저 본다(기존 요약들의 분기 순서와 동일). build 는 준비된 데이터만 다루므로 안에서 훅을 부르지 않는다.
 */
export function summarize(
  render: (data: MobileSummaryData) => ReactNode,
  queries: SummaryQueryState[],
  build: () => MobileSummaryData,
): ReactNode {
  if (queries.some(isPaused)) {
    return render(PAUSED_SUMMARY)
  }
  if (queries.some((q) => q.isLoading)) return render({ status: 'loading' })
  if (queries.some((q) => q.isError)) return render({ status: 'error' })
  return render(build())
}

/**
 * 캘린더 요약의 다음 일정 — 위젯과 같은 범위 계산(resolveCalendarRange)으로 같은 쿼리 키를 써 요청을 합치고,
 * 지금 이후 첫 일정(pickNextEvent)을 함께 돌려준다. params 없으면 오늘 하루(오늘 일정 본문과 같은 키).
 */
export function useNextCalendarEvent(params?: Record<string, unknown> | null) {
  const { from, to } = resolveCalendarRange(params)
  // WP-2199: 끈 캘린더의 일정은 다음 일정에 뽑지 않는다.
  const query = useVisibleCalendarEvents(from, to)
  // 어떤 기간이든 조회 범위 밖 종일 일정(M365 UTC 자정 저장분 등)을 날짜로 다시 거른다(WP-2198, WP-2200).
  const raw = query.data ?? []
  const events = eventsInRange(raw, from, to)
  return { query, events, next: pickNextEvent(events, new Date()) }
}
