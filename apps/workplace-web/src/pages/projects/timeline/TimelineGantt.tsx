import '@svar-ui/react-gantt/style.css'
// 행 40px·시간축 텍스트 위계 오버라이드(#646) — .timeline-gantt-root 스코프로만 적용.
import './timeline-gantt.css'

import {
  Gantt,
  type IApi,
  type IColumnConfig,
  type IScaleConfig,
  type ITask,
  registerScaleUnit,
  Willow,
  WillowDark,
} from '@svar-ui/react-gantt'
import { addDays, format, parseISO } from 'date-fns'
import { Diamond, Triangle } from 'lucide-react'
import { useTheme } from 'next-themes'
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { IconHint } from '@/components/overlay/IconHint'
import { formatDateKey, formatDateOnlyMonthDay, formatDateRangeMonthDay } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { IssueStatus } from '@/types/issue'

import { layoutCycleLabelLanes } from './cycleLabelLanes'
import {
  clusterLaneGroups,
  dayCellLabel,
  epicProgressPercent,
  ganttAxisBounds,
  groupKeyFromTaskId,
  groupLaneChipsByDate,
  groupTaskId,
  isEpicDelayed,
  isGroupTaskId,
  isWeekend,
  type LaneChipCluster,
  laneGroupLabelParts,
  rollupOverlay,
  weekMonthAdd,
  weekMonthDiff,
  weekMonthEnd,
  weekMonthOf,
  weekMonthStart,
  weeksInWeekMonth,
} from './timelineData'
import { type GridSortOrder, isUndatedRow, nullsLastSort, shownDuration, shownStart } from './timelineGridSort'
import { TimelineLegend } from './TimelineLegend'
import type {
  TimelineCycleBand,
  TimelineDependencyEdge,
  TimelineEpicGroup,
  TimelineMilestoneMarker,
  TimelineVersionMarker,
  TimelineZoom,
} from './timelineTypes'
import { useTimelineGridA11y } from './useTimelineGridA11y'
import { useTimelineGridKeyboard } from './useTimelineGridKeyboard'

// 데이터 모델(TimelineBar 등)은 timelineTypes.ts 로 이동했다 — timelineData.ts 와 이 파일이
// 서로의 타입을 import 하는 순환을 막기 위함(#649). 하위 호환을 위해 재노출한다.
export type {
  TimelineBar,
  TimelineCycleBand,
  TimelineDependencyEdge,
  TimelineEpicGroup,
  TimelineMilestoneMarker,
  TimelineVersionMarker,
} from './timelineTypes'

// 보기 단위 타입은 순수 로직(timelineData)도 쓰므로 timelineTypes 에 둔다(WP-889) — 기존 import 경로 호환용 재수출.
export type { TimelineZoom }

export interface TimelineGanttProps {
  /** 에픽 그룹 트리(#649) — bars 대신 groups 를 받아 부모(에픽)/자식(하위 이슈) 트리로 렌더한다. */
  groups: TimelineEpicGroup[]
  /** 펼친 그룹 key 목록 — localStorage 지속은 페이지(TimelinePage)가 소유. 빈 목록이면 전부 접힘이 기본. */
  expandedKeys: string[]
  /** SVAR 트리 토글 → 페이지 상태로 펼침 여부 보고. */
  onToggleGroup: (key: string, open: boolean) => void
  milestones: TimelineMilestoneMarker[]
  /** 버전 출시일(WP-888) — 마일스톤 레인 아래 별도 「버전」 레인. 없거나 비면 레인을 그리지 않는다. */
  versions?: TimelineVersionMarker[]
  cycles: TimelineCycleBand[]
  dependencies: TimelineDependencyEdge[]
  zoom: TimelineZoom
  /** 비멤버 조회 전용 모드 — 드래그/리사이즈/링크 편집 전면 비활성 */
  readOnly: boolean
  /** 마일스톤 추가·수정·삭제 가능 여부(WP-1008 — 프로젝트 OWNER·ADMIN) — 아니면 레인 클릭(생성)·칩 클릭(편집 팝오버)을 막는다. */
  canEditMilestones: boolean
  /** [오늘] 버튼 등에서 특정 날짜로 스크롤 이동 — 요청마다 새 객체(seq)라 같은 날짜를 다시 눌러도 스크롤한다(WP-938). */
  scrollRequest?: TimelineScrollRequest
  /** 조회 기간(WP-595) — 간트 축을 이 기간 앞뒤로 자르는 기준. null/없음이면 「전체」라 오늘 기준. */
  period?: { from: string; to: string } | null
  /** 사이클 소속 거름(WP-1330) — 막대가 기간 밖이어도 축을 잘라내지 않고 막대 범위까지 넓힌다. */
  fitAllBars?: boolean
  /** 막대 이동/리사이즈 저장. 실패하면 reject 해야 간트가 서버 상태로 되돌린다(아래 saveFailures 참조). */
  onBarChange: (issueNumber: number, change: { startDate: string; dueDate: string }) => Promise<unknown>
  /** 막대·행 클릭 → 이슈 상세로. projectKey 는 다른 프로젝트 에픽 그룹 행(WP-1039)일 때만 — 없으면 이 프로젝트. */
  onBarClick: (issueNumber: number, projectKey?: string) => void
  onMilestoneClick: (id: number, anchorRect: DOMRect) => void
  /** 버전 칩 클릭 → 버전 상세로 이동(레인 빈 곳 클릭은 동작 없음). */
  onVersionClick?: (id: number) => void
  onLaneClick: (date: string, anchorRect: DOMRect) => void
}

// 그룹(에픽) 행의 SVAR task id 는 문자열 네임스페이스로 이슈번호(number)와 분리한다.
// 마일스톤 레인 좌측 "마일스톤" 라벨 폭 + 여백 확보용 고정값(px) — 우측 스크롤 시 칩의
// translateX 가 음수에 가까워지며 라벨 위로 겹치는 것을 막는다. 라벨 실측 대신 고정 여백을
// 쓴 것은 이 스코프에서 동적 폭 측정이 과설계이기 때문(YAGNI).
const MILESTONE_LABEL_RESERVED_PX = 64
// 레인 항목의 날짜 — 날짜 묶음·화면 묶음·배치·목록이 같은 함수를 쓴다.
const milestoneDate = (m: TimelineMilestoneMarker) => m.dueDate
const versionDate = (v: TimelineVersionMarker) => v.date
// versions 기본값 — 렌더마다 새 배열이 되어 오버레이 effect 가 매번 다시 돌지 않게 고정 참조.
const NO_VERSIONS: TimelineVersionMarker[] = []
// 레인 칩을 따로 둘 최소 날짜 간격(px, WP-1047) — 이보다 가까운 날짜의 칩은 하나로 묶는다. 짧은 버전 칩 한 개 폭 안팎이고,
// 실제 칩이 더 넓으면 그려진 칩 폭으로 늘린다(laneGaps).
const LANE_CHIP_MIN_GAP_PX = 96
// 사이클 칸(WP-1642) 띠 한 줄 간격(px) — 띠 높이 18px(h-4.5) + 줄 사이 2px. 겹치는 사이클은 이 간격만큼 아래 줄로 내린다(WP-489).
const CYCLE_LANE_LINE_PX = 20
// 사이클 칸 위아래 여백(px) — 칸 높이 = 여백*2 + 줄 수 * 줄 간격(WP-1642).
const CYCLE_LANE_PAD_PX = 4
// 이어지는 사이클 띠 사이 틈(px, WP-1642) — 띠 너비에서 오른쪽을 이만큼 덜어 바로 붙은 주간 사이클도 띠가 나뉘어 보이게 한다.
const CYCLE_BAND_GAP_PX = 2
// 사이클 띠 최대 줄 수(WP-1439) — 사이클 칸이 간트 세로 공간을 너무 먹지 않게 칸 높이를 2줄(48px)로 묶는 상한이다(WP-1642).
// 넘치는 사이클은 마지막 줄 띠의 「+N」 으로 접는다.
const CYCLE_LABEL_MAX_LANES = 2
// 간트 행 높이(px) — SVAR cellHeight 와 timeline-gantt.css 의 40px 행(#646)과 같은 값.
const ROW_HEIGHT_PX = 40
// 막대 안 라벨 여유(px, WP-2201) — 왼쪽 색 띠(3px)와 양옆 숨 쉴 틈. 라벨 글자 폭이 막대 폭에서 이만큼 뺀 것보다 크면 바깥에 둔다.
const LABEL_INSET_PX = 8

// 미정 하위 task 의 id 네임스페이스 — 숫자 이슈번호와 분리해 정적 CSS(막대 숨김)·클릭 분기에 사용.
const UNDATED_ID_PREFIX = 'undated-'

// 이슈 상태별 막대 색상 — IssueStatusIcon/IssueStatusBadge 와 동일한 시맨틱 토큰(hex 금지). CANCELED 는 「취소」 상태 필터일 때만
// 막대로 온다(WP-247) — 흐린 회색.
const STATUS_BAR_COLOR: Record<IssueStatus, string> = {
  TODO: 'var(--muted-foreground)',
  IN_PROGRESS: 'var(--primary)',
  DONE: 'var(--success)',
  CANCELED: 'color-mix(in oklab, var(--muted-foreground) 55%, transparent)',
}

// 에픽 요약 막대에 주입하는 얇은 막대 CSS 변수(WP-249) — timeline-gantt.css 의 ::after 가 읽는다. 값이 없으면 모두 제거.
const ROLLUP_VARS = ['--rollup-left', '--rollup-width', '--rollup-in-start', '--rollup-in-end'] as const
const NO_ROLLUP_VALUES = ROLLUP_VARS.map(() => '')

// 주 보기 위쪽 행은 주 경계에 맞춘 달(WP-605) — SVAR 기본 'month' 는 달 경계 주를 양쪽 달에 두 번 세어 축이 길수록
// 아래쪽 주 칸보다 밀린다. 단위는 모듈 로드 때 한 번 등록한다(같은 이름 재등록은 덮어쓰기라 HMR 에도 안전).
/** 걸어 둔 차트 스크롤 — 걸 날짜(건 뒤 비운다)와 예약한 프레임. */
/**
 * 스크롤 요청 — 날짜만 넘기면 같은 날짜를 다시 요청할 때(「전체」 기간에서 처음 진입 날짜 = 「오늘」, 「오늘」 두 번) 상태가
 * 바뀌지 않아 효과가 다시 돌지 않았다(WP-938). 요청마다 seq 를 올린 새 객체로 넘겨 매번 스크롤하게 한다.
 */
export interface TimelineScrollRequest {
  date: string
  seq: number
}

interface PendingScroll {
  date: string | null
  frame: number
}

// 앱이 건 차트 스크롤 수 — 모듈에 하나만 두어 간트가 다시 마운트돼도 줄지 않는다(E2E 가 잡아 둔 수보다 늘 커진다).
let scrollSeq = 0

/**
 * 앱이 차트를 옮긴 뒤 부른다 — SVAR 상태의 scrollLeft 를 DOM 에도 바로 쓰고 차트 뿌리의 `data-scroll-seq` 를 하나 올린다.
 * 스크롤이 부하에 따라 늦게 와서, 그 전에 막대를 재면 잰 직후 차트가 밀려 좌표가 어긋났다. E2E 는 이 수가 오르길 기다린 뒤
 * 잰다(e2e/fixtures/timeline.ts). SVAR 는 상태를 다음 그리기에서야 DOM 에 써서, 수만 먼저 올리면 아직 안 옮긴 차트를 잴 수
 * 있어 DOM 도 함께 맞춘다. 같은 날짜로 다시 걸어도(「오늘」 두 번) 구분되게 날짜가 아니라 수를 남긴다.
 */
function markScrolled(api: IApi, root: HTMLElement | null) {
  const scroller = root?.querySelector<HTMLElement>('.wx-chart')
  const { scrollLeft } = api.getState()
  if (scroller && typeof scrollLeft === 'number') scroller.scrollLeft = scrollLeft
  root?.setAttribute('data-scroll-seq', String(++scrollSeq))
}

/**
 * 한 프레임 뒤 scroll-chart 를 건다(이미 예약한 프레임은 취소). 그때 api 가 아직 없으면 날짜를 남겨 둔다 —
 * api 가 붙을 때(Gantt ref) 다시 부른다. SVAR 가 차트 폭을 아직 재지 않았거나 차트가 숨어 폭이 0 일 때도 날짜를 남기고
 * `resize-chart` 액션이 오면 다시 부른다(WP-3452) — 폭 없이 걸면 SVAR 가 값을 축 안으로 자르지 않아 스크롤이 축 밖에 남고,
 * 축이 차트보다 좁으면 DOM scroll 이벤트도 없어 눈금·의존 화살표가 계속 비었다.
 * 효과·ref 콜백·액션 구독에서 부르므로 refs 만 읽는 모듈 함수로 둔다(의존성 없음).
 */
function applyScroll(pending: PendingScroll, apiRef: RefObject<IApi | null>, rootRef: RefObject<HTMLDivElement | null>) {
  cancelAnimationFrame(pending.frame)
  pending.frame = requestAnimationFrame(() => {
    const api = apiRef.current
    if (!pending.date || !api || !((api.getState()._chartWidth ?? 0) > 0)) return
    api.exec('scroll-chart', { date: parseISO(pending.date) })
    markScrolled(api, rootRef.current)
    pending.date = null
  })
}

/**
 * 레인 칩을 따로 둘 최소 간격(px, WP-1047) — 기본은 LANE_CHIP_MIN_GAP_PX, 그려진 칩이 더 넓으면(긴 이름·큰 「+N」) 그 폭까지
 * 늘린다. 그리기 전(레이아웃 effect)에 재므로 넓은 칩이 겹친 채 보이지 않는다. 한 보기·한 데이터 안에서는 늘기만 해 몇 번 안에
 * 멈추고, 보기나 항목이 바뀌면 기본값부터 다시 잰다 — 사라진 긴 이름 때문에 계속 넓게 묶이지 않게.
 */
function useLaneChipGap(groups: unknown, zoom: TimelineZoom, chipRefs: RefObject<Map<string, HTMLButtonElement>>): number {
  const [measured, setMeasured] = useState<{ groups: unknown; zoom: TimelineZoom; gap: number } | null>(null)
  const gap = measured && measured.groups === groups && measured.zoom === zoom ? measured.gap : LANE_CHIP_MIN_GAP_PX
  useLayoutEffect(() => {
    const widest = Math.max(0, ...[...chipRefs.current.values()].map((chip) => chip.offsetWidth)) + 4
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 그려진 칩 폭은 DOM 에서만 잴 수 있고, 그리기 전에 다시 묶어야 겹친 칩이 보이지 않는다.
    if (widest > gap) setMeasured({ groups, zoom, gap: widest })
  }, [groups, zoom, gap, chipRefs])
  return gap
}

// 보기 전환 뒤 새 축이 DOM 에 반영되길 기다리는 최대 프레임(약 1초) — 그 뒤엔 있는 축으로 가운데를 맞춘다.
const RECENTER_MAX_FRAMES = 60

const WEEK_MONTH_UNIT = 'weekmonth'
registerScaleUnit(WEEK_MONTH_UNIT, {
  start: weekMonthStart,
  end: weekMonthEnd,
  isSame: (a, b) => weekMonthOf(a).getTime() === weekMonthOf(b).getTime(),
  add: weekMonthAdd,
  diff: weekMonthDiff,
  smallerCount: { week: weeksInWeekMonth, day: (date: Date) => weeksInWeekMonth(date) * 7 },
})

const WEEK_SCALES: IScaleConfig[] = [
  { unit: WEEK_MONTH_UNIT, step: 1, format: (date) => format(weekMonthOf(date), 'yyyy년 M월') },
  { unit: 'week', step: 1, format: (date) => format(date, "'W'w") },
]

// 일 보기(WP-889) — 위 행은 달, 아래 행은 날짜·요일. 일은 달 안에 딱 맞게 나뉘어 주 보기처럼 칸이 밀리지 않는다.
const DAY_SCALES: IScaleConfig[] = [
  { unit: 'month', step: 1, format: (date) => format(date, 'yyyy년 M월') },
  { unit: 'day', step: 1, format: dayCellLabel },
]

// 보기마다 칸 폭(px) — 일 보기는 「25 토」 라벨(12px)이 잘리지 않는 최소 폭, 주(한 주)·월(한 달)은 SVAR 기본 폭(100)과 같다.
// SVAR 에 늘 이 값을 넘겨, 레인 칩 묶음(WP-1047)이 쓰는 하루 폭(PX_PER_DAY_BY_ZOOM)과 실제 축이 어긋나지 않게 한다.
const CELL_WIDTH_BY_ZOOM: Record<TimelineZoom, number> = { day: 44, week: 100, month: 100 }
// 보기마다 하루 폭(px) — 칸 폭에서 정한다. 축을 재서 상태로 두면 첫 그림이 묶이기 전 모양으로 한 번 그려지고, 보기를 바꾼
// 직후엔 SVAR 가 새 축을 다음 프레임에 재 이전 보기 폭으로 묶였다. 월은 평균 일수로 나눈다(묶음 판정용이라 충분하다).
const PX_PER_DAY_BY_ZOOM: Record<TimelineZoom, number> = {
  day: CELL_WIDTH_BY_ZOOM.day,
  week: CELL_WIDTH_BY_ZOOM.week / 7,
  month: CELL_WIDTH_BY_ZOOM.month / 30.44,
}

const MONTH_SCALES: IScaleConfig[] = [
  { unit: 'year', step: 1, format: (date) => format(date, 'yyyy년') },
  { unit: 'month', step: 1, format: (date) => format(date, 'M월') },
]

const SCALES_BY_ZOOM: Record<TimelineZoom, IScaleConfig[]> = {
  day: DAY_SCALES,
  week: WEEK_SCALES,
  month: MONTH_SCALES,
}

// 보기의 가장 작은 눈금 단위 — SVAR 축(_scales.minUnit)이 이 보기로 바뀌었는지 볼 때 쓴다.
const minUnitOf = (zoom: TimelineZoom) => SCALES_BY_ZOOM[zoom][SCALES_BY_ZOOM[zoom].length - 1].unit

// 지금 적용 중인 목록 정렬 — Gantt 의 'sort-tasks' intercept 가 SVAR 가 정렬하기 바로 앞에 넣는다(WP-3027 리뷰 후속).
// 시작일·기간 열 비교 함수가 이번 정렬의 방향을 읽는다(SVAR 는 비교 함수에 방향을 넘기지 않고 내림차순이면 결과 부호만 뒤집는다).
// 정렬은 intercept 바로 뒤에 동기로 도므로(lib-state EventBus.exec) 컴포넌트 밖 값이어도 그 정렬의 방향과 어긋나지 않는다 — 타임라인을
// 둘 띄워도 각자의 정렬 직전에 덮어쓴다. 컴포넌트 안 ref 로 두면 열 설정을 렌더 중에 만들며 ref 를 넘기게 돼(react-hooks/refs) 밖에 둔다.
let activeGridSort: { key: string; order: GridSortOrder }[] = []
const gridSortOrder = (key: string): GridSortOrder => activeGridSort.find((s) => s.key === key)?.order ?? 'asc'
// 같은 api 인스턴스에 두 번 구독하지 않게 구독한 인스턴스를 기억한다(WP-3027 리뷰 후속) — Gantt ref 콜백이 인라인이라
// 렌더마다 null → api 로 다시 불려, apiRef 비교만으로는 리렌더마다 open-task·sort-tasks 구독이 쌓였다.
const subscribedGanttApis = new WeakSet<IApi>()

// SVAR 기본 그리드 컬럼 헤더가 영문(Task name/Start date/Duration)이라 앱 전체 한국어 UI와
// 어긋남 — id/width 는 SVAR 기본값(getDefaultColumns)을 유지하고 header 텍스트만 교체한다.
const GRID_COLUMNS: IColumnConfig[] = [
  // 240 — 취소 에픽에서 옮겨진 이슈의 「← 원래 에픽」 접미사가 잘리지 않게(WP-247 UI 리뷰).
  { id: 'text', header: '이슈', width: 240, flexgrow: 1, sort: true },
  // 미정 행(날짜 없는 하위/막대 없는 에픽)은 시작일/기간 대신 "미정" 표기. template 을 주면 SVAR
  // 기본 포매터(start=%d-%m-%Y) 대신 이 함수가 쓰인다. 날짜는 다른 목록과 같은 연-월-일(WP-633) — SVAR 기본
  // 일-월-연(「11-10-2026」)은 11월 10일로 읽히기 쉬웠다.
  {
    id: 'start',
    header: '시작일',
    width: 120,
    align: 'center',
    // placeholder 날짜가 아니라 보이는 값으로 비교하고 「미정」 행은 늘 뒤로(WP-3027 리뷰 후속).
    sort: nullsLastSort(shownStart, () => gridSortOrder('start')),
    // 시작일만 있는 미정 하위는 「미정」 대신 실제 시작일을 보인다(WP-484) — 막대·기간은 여전히 없다(마감일 기준 일정).
    // 보이는 값은 정렬 비교와 같은 shownStart 로 구한다 — 표시와 정렬 기준이 어긋나지 않게.
    template: (_value: Date, row: ITask) => {
      const shown = shownStart(row)
      if (shown != null) return formatDateKey(new Date(shown))
      return isUndatedRow(row) ? '미정' : ''
    },
  },
  {
    id: 'duration',
    header: '기간',
    width: 100,
    align: 'center',
    sort: nullsLastSort(shownDuration, () => gridSortOrder('duration')),
    // 기간은 일 단위 — 숫자만 보이면 며칠인지 알기 어려웠다(WP-633)
    template: (value: number, row: ITask) => (isUndatedRow(row) || value == null ? '' : `${value}일`),
  },
]

/**
 * TimelineBar/Milestone/Cycle/Dependency 데이터 모델을 SVAR React Gantt 의
 * task/link 스키마로 변환해 렌더링하는 어댑터. 페이지 쪽은 SVAR 내부 API를
 * 전혀 알 필요 없이 이 컴포넌트의 props 만 소비한다.
 */
export function TimelineGantt({
  groups,
  expandedKeys,
  onToggleGroup,
  milestones,
  versions = NO_VERSIONS,
  cycles,
  dependencies,
  zoom,
  readOnly,
  canEditMilestones,
  scrollRequest,
  period,
  fitAllBars = false,
  onBarChange,
  onBarClick,
  onMilestoneClick,
  onVersionClick,
  onLaneClick,
}: TimelineGanttProps) {
  const apiRef = useRef<IApi | null>(null)
  // 사용자가 고른 마지막 목록 정렬(WP-3027) — 아직 정렬하지 않았으면 빈 배열. SVAR 는 tasks 참조가 바뀌면 정렬을 비우므로 아래 이펙트에서 다시 건다.
  const sortRef = useRef<{ key: string; order: 'asc' | 'desc' }[]>([])
  const containerRef = useRef<HTMLDivElement | null>(null)
  const todayLineRef = useRef<HTMLDivElement | null>(null)
  const cycleBandLabelRefs = useRef(new Map<number, HTMLDivElement>())
  // 마일스톤 레인 칩/세로 점선 DOM 참조(#648) — SVAR task 가 아니라 별도 오버레이라 자체 ref 맵으로 관리한다.
  // 칩은 같은 날짜끼리 하나로 묶어 날짜(yyyy-MM-dd)로, 점선은 항목 id 로 찾는다(WP-1027).
  const milestoneChipRefs = useRef(new Map<string, HTMLButtonElement>())
  const milestoneVlineRefs = useRef(new Map<number, HTMLDivElement>())
  // 마일스톤 레인과 그 아래 차트의 그리드/차트 경계선을 잇는 구분선 — 레인이 별도 sibling div라
  // SVAR 내부 구분선이 이 행 높이에서는 그려지지 않아 시각적으로 끊겨 보이는 문제를 보정한다.
  const milestoneDividerRef = useRef<HTMLDivElement | null>(null)
  // 버전 레인(WP-888) — 마일스톤 레인과 같은 방식의 칩/구분선 참조. 세로 점선 대신 레인 안에 버전마다 출시일 점을 찍는다
  // (WP-1047 — 릴리스가 잦아 점선이 차트 내용을 가렸다). 점은 항목 id 로 찾는다.
  const versionChipRefs = useRef(new Map<string, HTMLButtonElement>())
  const versionDotRefs = useRef(new Map<number, HTMLDivElement>())
  const versionDividerRef = useRef<HTMLDivElement | null>(null)
  // 사이클 칸(WP-1642) 의 그리드/차트 경계 구분선 — 마일스톤·버전 칸과 같은 이유로 baseLeft 에 맞춰 둔다.
  const cycleDividerRef = useRef<HTMLDivElement | null>(null)
  // 같은 날짜 칩 묶음(WP-1027) — 같은 날짜를 옆으로 밀면 뒤 칩이 다른 날짜로 읽히므로 날짜마다 칩 하나로 그린다.
  // 입력은 milestonesToMarkers·versionsToMarkers 가 이미 날짜 → 이름 → id 순으로 준다.
  const milestoneGroups = useMemo(() => groupLaneChipsByDate(milestones, milestoneDate), [milestones])
  const versionGroups = useMemo(() => groupLaneChipsByDate(versions, versionDate), [versions])
  // 화면에서 가까운 날짜 칩 묶음(WP-1047) — 보기(일·주·월)마다 하루 폭이 달라 묶음도 달라진다. 축을 조회 기간으로 잘랐는데
  // (autoScale 끔) 그 축이 차트보다 좁으면 SVAR 가 칸을 늘린다 — 늘린 비율(axisStretch, 아래 오버레이 효과가 잰다)만큼 키운다.
  // 재기 전엔 늘리지 않은 폭으로 묶는데, 그쪽은 칩 사이가 실제보다 좁게 보는 것이라 더 묶일 뿐 겹치지 않는다.
  const [axisStretch, setAxisStretch] = useState<{ zoom: TimelineZoom; ratio: number } | null>(null)
  const pxPerDay = PX_PER_DAY_BY_ZOOM[zoom] * (axisStretch?.zoom === zoom ? axisStretch.ratio : 1)
  const milestoneGap = useLaneChipGap(milestoneGroups, zoom, milestoneChipRefs)
  const versionGap = useLaneChipGap(versionGroups, zoom, versionChipRefs)
  const milestoneClusters = useMemo(
    () => clusterLaneGroups(milestoneGroups, pxPerDay, milestoneGap),
    [milestoneGroups, pxPerDay, milestoneGap],
  )
  const versionClusters = useMemo(
    () => clusterLaneGroups(versionGroups, pxPerDay, versionGap),
    [versionGroups, pxPerDay, versionGap],
  )
  // onToggleGroup 최신 참조 — api.on 구독 콜백이 stale closure 를 잡지 않도록.
  // 렌더 중 ref 갱신은 React Compiler 가 금지하므로(react-hooks/refs) 이펙트에서 갱신한다.
  const onToggleGroupRef = useRef(onToggleGroup)
  useEffect(() => {
    onToggleGroupRef.current = onToggleGroup
  }, [onToggleGroup])

  // 그룹(에픽)의 하위 이슈 막대를 평탄화 — 색상 주입 이펙트/의존성 필터링용(#649, groups.flatMap 반복 방지).
  const bars = useMemo(() => groups.flatMap((g) => g.bars), [groups])

  // 에픽 막대 아래 얇은 막대(하위 실제 범위, WP-249) — 요약 막대 id → ROLLUP_VARS 순서의 CSS 값(%)을 미리 만든다.
  // rollup 은 range 가 에픽 자체 기간일 때만 있으므로 range 도 항상 있다.
  const rollupValuesByTaskId = useMemo(
    () =>
      new Map(
        groups.flatMap((g) => {
          if (!g.range || !g.rollup) return []
          const o = rollupOverlay(g.range, g.rollup)
          return [[groupTaskId(g.key), [o.left, o.width, o.inStart, o.inEnd].map((v) => `${v}%`)] as const]
        }),
      ),
    [groups],
  )

  // 요약 막대 id → 종료 상태(WP-247). 진행 중 에픽은 넣지 않아 속성이 없다.
  const epicStatusByTaskId = useMemo(
    () => new Map(groups.flatMap((g) => (g.status === 'DONE' || g.status === 'CANCELED' ? [[groupTaskId(g.key), g.status] as const] : []))),
    [groups],
  )

  // 요약 막대 id → 에픽 진행률(%) (WP-2201). 진행 중 에픽은 하위 완료 비율, DONE 은 100, CANCELED·막대 없음(range null)은 넣지 않아 변수가 없다.
  const epicProgressByTaskId = useMemo(
    () =>
      new Map(
        groups.flatMap((g) => {
          if (!g.range || g.status === 'CANCELED') return []
          return [[groupTaskId(g.key), g.status === 'DONE' ? 100 : epicProgressPercent(g)] as const]
        }),
      ),
    [groups],
  )

  // 지연 에픽 요약 막대 id 집합(WP-2201) — 오늘은 렌더 시점 기준. CSS 가 data-epic-delayed 로 칠한다.
  const epicDelayedTaskIds = useMemo(() => {
    const today = new Date()
    return new Set(groups.filter((g) => isEpicDelayed(g, today)).map((g) => groupTaskId(g.key)))
  }, [groups])

  // 요약 막대 id → 에픽 색 토큰(WP-1017). 색은 CSS 가 data-epic-color 로 칠하고, 완료·취소(data-epic-status) 막대는 CSS 가 빼 상태 색이 그대로다.
  const epicColorByTaskId = useMemo(
    () => new Map(groups.flatMap((g) => (g.colorToken ? [[groupTaskId(g.key), g.colorToken] as const] : []))),
    [groups],
  )

  // 막대 저장 실패 횟수 — 그룹 행에 실어 SVAR 가 tasks 를 다시 파싱하게 한다(WP-248). SVAR init 은 새 tasks 를
  // 이전 값과 깊은 비교해 같으면 무시하므로, 실패 후 재조회 응답이 이전과 같으면 드래그로 옮겨진 막대(와 하위 기준으로
  // 재계산된 에픽 요약 막대)가 그대로 남는다.
  const [saveFailures, setSaveFailures] = useState(0)

  const tasks = useMemo<ITask[]>(() => {
    // SVAR 는 bar 엘리먼트에 task 필드 기반 커스텀 className 주입 API 가 없음(고정 `wx-bar wx-${type}`,
    // 스파이크 노트 참조) — 상태별 색상은 아래 이펙트에서 DOM에 직접 CSS 변수를 주입해 구현한다(#639).
    // 마일스톤은 더 이상 SVAR task 로 렌더되지 않는다(#648) — 이슈 행을 차지하지 않도록 상단 고정
    // 레인(칩)+세로 점선 오버레이로 완전히 분리했다.
    // 에픽 그룹 트리(#649) — 그룹 행(summary) + 자식 행(task, parent 연결)을 순서대로 쌓는다.
    const expanded = new Set(expandedKeys)
    const result: ITask[] = []
    for (const group of groups) {
      const groupId = groupTaskId(group.key)
      const fallbackDate = group.range?.start ?? group.range?.due ?? group.bars[0]?.due ?? format(new Date(), 'yyyy-MM-dd')
      const fallbackDue = group.range?.due ?? group.bars[0]?.due ?? fallbackDate
      // SVAR 내부 트리 빌더(Nt2, dist/index.es.js toArray)는 `open === true` 인 노드를 만나면
      // 무조건 `n.data.forEach` 로 자식을 순회한다 — 자식이 한 번도 추가되지 않아 `data` 가
      // undefined 이거나 명시적으로 null 로 비워진(_clearBranch) 노드에 `open: true` 를 주면
      // `null/undefined.forEach()` 로 크래시한다(#656). `type` 은 이 크래시와 무관하며(둘 다
      // 영향받음), 실제 불변식은 "자식이 없으면 open 필드 자체를 넣지 않는다"이다.
      // 그룹은 항상 summary 로 렌더(완료·취소 에픽 식별 위해 wx-summary 클래스 필요, WP-247).
      // 자식이 없는 그룹은 open 필드를 넣지 않음(#656 가드) — 완료/취소 에픽은 색칠되지만 펼칠 수 없다.
      const hasChildren = group.bars.length > 0 || group.undatedChildren.length > 0
      // range 가 null 이면 그릴 에픽 막대가 없다 — id 에 '-nobar' 를 붙여 정적 CSS 로 막대만 숨긴다.
      const noBar = group.range === null
      const summaryId = noBar ? `${groupId}-nobar` : groupId
      // 진행률은 텍스트로 병기 — SVAR 그리드 셀 커스텀 렌더 미지원 전제의 안전한 표현.
      // 에픽 없음 그룹(epicNumber === null)은 진행률 대신 최상위 이슈(막대) 개수를 병기한다.
      const baseText =
        group.epicNumber === null
          ? `${group.title} (${group.bars.length})`
          : group.total > 0
            ? `${group.title} (${group.done}/${group.total})`
            : group.title
      // 완료·취소 에픽은 그리드에 상태를 병기한다(WP-247) — 진행률과 같은 이유로 text 에 싣는다(셀 커스텀 렌더 미사용).
      const statusSuffix = group.status === 'DONE' ? ' · 완료' : group.status === 'CANCELED' ? ' · 취소' : ''
      result.push({
        id: summaryId,
        text: baseText + statusSuffix,
        // no-epic 도 range 를 롤업해 받으므로(#662) 그리드 시작일/기간 컬럼엔 항상 실제 값이 뜬다.
        // 그래도 range 자체가 비는 케이스(막대 없는 에픽)를 위해 group.bars[0]?.due 폴백은 유지 (SVAR 는 start 필수).
        start: parseISO(fallbackDate),
        end: addDays(parseISO(fallbackDue), 1),
        type: 'summary',
        ...(hasChildren ? { open: expanded.has(group.key) } : {}),
        ...(noBar ? { nobar: true } : {}), // 시작일/기간 컬럼 "미정" 표기용 마커
        saveFailures, // 위 saveFailures 참조 — 그룹 행에만 실어도 깊은 비교가 깨진다
      })
      // 날짜 있는 막대 먼저(묶음 안 시작일 순, WP-1330), 미정 하위는 그 뒤 — 「날짜 없는 이슈는 마지막」.
      for (const bar of group.bars) {
        const startDate = bar.start ? parseISO(bar.start) : parseISO(bar.due)
        const endDate = addDays(parseISO(bar.due), 1)
        result.push({
          id: bar.issueNumber,
          parent: groupId,
          text: `${bar.issueKey} ${bar.title}${bar.formerEpicTitle ? ` ← ${bar.formerEpicTitle}` : ''}`,
          start: startDate,
          end: endDate,
          type: 'task',
          progress: bar.status === 'DONE' ? 100 : 0,
          dueOnly: bar.start === null,
          status: bar.status,
        })
      }
      // 미정 하위(#에픽펼침) — 에픽 아래 그리드 행으로만 보이고 간트 막대는 CSS 로 숨긴다.
      // unscheduled:true 로 두어 에픽 요약 막대 span 계산에서 제외한다(placeholder 날짜가 span 을 늘리지 않게).
      for (const kid of group.undatedChildren) {
        result.push({
          id: `${UNDATED_ID_PREFIX}${kid.number}`,
          parent: summaryId,
          text: `${kid.projectKey}-${kid.number} ${kid.title}`,
          start: parseISO(fallbackDate),
          end: addDays(parseISO(fallbackDate), 1),
          type: 'task',
          unscheduled: true,
          undated: true,
          undatedStart: kid.startDate, // 시작일 컬럼 표기용(WP-484) — 막대 날짜(start)는 placeholder 라 쓰지 않는다
          issueNumber: kid.number,
        })
      }
    }
    return result
  }, [groups, expandedKeys, saveFailures])

  // 정렬 복원(WP-3027) — SVAR init 은 tasks 밖 설정 변경·테마 전환 리마운트에도 _sort 를 비우므로 의존성 없이 매 커밋 뒤 본다.
  // 풀려 있으면 기억한 정렬을 api.exec 로 다시 건다(첫 열 교체, 나머지 add: true — 여러 열 정렬 보존).
  // 자식 Gantt 의 init effect 가 이 effect 보다 먼저 돌아 비움 → 다시 걸기 순서가 보장된다. 이미 걸려 있으면 건드리지 않아 루프가 없다.
  useEffect(() => {
    const api = apiRef.current
    const sorts = sortRef.current
    if (!api || sorts.length === 0) return
    // getState 타입이 내부 필드 _sort 를 노출하지 않아 필요한 모양만 좁게 단언한다.
    const current = (api.getState() as { _sort?: unknown[] | null })._sort
    if (current && current.length > 0) return
    sorts.forEach(({ key, order }, idx) => {
      api.exec('sort-tasks', idx === 0 ? { key, order } : { key, order, add: true })
    })
  })

  // 이슈번호 → 마감일 맵 — 의존성 모순(#669) 판정에 사용. bars 는 이미 화면에 렌더되는 이슈만 담고
  // 있으므로 별도 조회 없이 여기서 파생한다.
  const dueDateByIssueNumber = useMemo(() => {
    const map = new Map<number, string>()
    for (const bar of bars) map.set(bar.issueNumber, bar.due)
    return map
  }, [bars])

  // 간트 축 범위(WP-595) — 막대가 조회 기간 앞뒤로 크게 넘으면(예: 1900~2099) 축을 그 안으로 자른다. 기간 안 마커가 막대 밖에 있으면
  // 그 마커까지 넓힌다(WP-1146). 둘 다 아니면 undefined 라 SVAR 자동 범위(autoScale)를 그대로 쓴다. 200년 축에서는 처음 열 때도 「오늘」을 눌러도 엉뚱한 해가 보였다.
  const periodFrom = period?.from
  const periodTo = period?.to
  const axis = useMemo(() => {
    let min: Date | null = null
    let max: Date | null = null
    for (const t of tasks) {
      if (t.start && (!min || t.start < min)) min = t.start
      if (t.end && (!max || t.end > max)) max = t.end
    }
    const range = periodFrom && periodTo ? { from: periodFrom, to: periodTo } : null
    // 마일스톤·버전 마커도 축에 담는다 — 막대보다 이른 지난 마감 마일스톤이 축 밖에서 숨지 않게(WP-1146).
    const markerDates = [...milestones.map((m) => parseISO(m.dueDate)), ...versions.map((v) => parseISO(v.date))]
    return ganttAxisBounds(min, max, range, new Date(), markerDates, { fitData: fitAllBars })
  }, [tasks, periodFrom, periodTo, milestones, versions, fitAllBars])

  const links = useMemo(
    () =>
      dependencies.map((edge, index) => {
        const predecessorDue = dueDateByIssueNumber.get(edge.fromIssueNumber)
        const successorDue = dueDateByIssueNumber.get(edge.toIssueNumber)
        // 후행 마감일 < 선행 마감일 — 의존성 순서와 실제 일정이 모순되는 링크(#669, soft 시각 경고).
        // 완료 여부는 보지 않는다(결정 코멘트: 타임라인 축은 날짜 비교만).
        const contradictory = !!(predecessorDue && successorDue && successorDue < predecessorDue)
        return {
          id: `dep-${edge.fromIssueNumber}-${edge.toIssueNumber}-${index}`,
          source: edge.fromIssueNumber,
          target: edge.toIssueNumber,
          // 이 앱의 유일한 의존성 유형은 "선행 필요"(finish-to-start) — 선행 이슈가 끝나야
          // 후행 이슈가 시작 가능하다는 의미이므로 화살표는 e2s(end-to-start)여야 한다(#671).
          type: 'e2s' as const,
          contradictory,
        }
      }),
    [dependencies, dueDateByIssueNumber],
  )

  // 사이클 이름표 줄 배정(WP-1439) — 줄 수 상한 안에서 그릴 이름표와 접힌 사이클. 날짜만 보므로 스크롤·보기와 무관하다.
  const cycleLabelSlots = useMemo(() => layoutCycleLabelLanes(cycles, CYCLE_LABEL_MAX_LANES), [cycles])
  // 사이클 칸 높이(WP-1642) — 실제로 쓰는 줄 수만큼만 키운다(겹치는 사이클이 없으면 한 줄).
  const cycleLaneCount = useMemo(
    () => Math.max(1, ...[...cycleLabelSlots.values()].map((slot) => slot.lane + 1)),
    [cycleLabelSlots],
  )

  // 사이클 구간에 속한 날짜는 highlightTime 이 반환하는 CSS 클래스로 셀 배경을 물들인다.
  const highlightTime = useMemo(() => {
    const bands = cycles.map((cycle) => ({
      start: parseISO(cycle.startDate).getTime(),
      end: parseISO(cycle.endDate).getTime(),
    }))
    // SVAR 는 일 단위 칸마다 부른다(일 보기에서만 칸이 하루) — 일 보기에서는 주말 음영(WP-889)도 함께 단다.
    const shadeWeekends = zoom === 'day'
    return (date: Date) => {
      const time = date.getTime()
      const classes: string[] = []
      if (bands.some((band) => time >= band.start && time < band.end)) classes.push('timeline-cycle-band')
      if (shadeWeekends && isWeekend(date)) classes.push('timeline-weekend')
      return classes.join(' ')
    }
  }, [cycles, zoom])

  const scales = SCALES_BY_ZOOM[zoom]
  // SVAR 는 <Willow>/<WillowDark> 테마 래퍼가 있어야 CSS 변수(막대 배경·보더·마일스톤 다이아몬드 등)가
  // 채워진다 — 래퍼 없이 렌더하면 막대가 투명해져 텍스트만 남는다. 앱 폰트 스택 유지 위해 fonts=false.
  const { resolvedTheme } = useTheme()
  const ThemeWrapper = resolvedTheme === 'dark' ? WillowDark : Willow

  // scroll-chart 는 한 프레임 미뤄 부른다 — 간트가 처음 마운트되는 그 커밋에서 바로 부르면 SVAR 가 차트 폭을 재기 전이라
  // 시간축 눈금·의존 화살표가 그려지지 않았다. 상태 목록 관문(WP-938) 뒤에 마운트되면 날짜가 이미 정해진 채 첫 커밋을 맞는다.
  // 그 프레임에 아직 api 가 붙지 않았거나 SVAR 가 차트 폭을 재기 전이면(WP-3452 — 폭 없이 걸면 스크롤이 축 밖에 남아 눈금·화살표가
  // 계속 빈다) 날짜를 남겨 두었다가 api 가 붙을 때·폭이 재질 때(아래 Gantt ref) 다시 건다(applyScroll).
  const scrollRef = useRef<PendingScroll>({ date: null, frame: 0 })
  useEffect(() => {
    if (!scrollRequest) return
    const pending = scrollRef.current
    pending.date = scrollRequest.date
    applyScroll(pending, apiRef, containerRef)
    return () => cancelAnimationFrame(pending.frame)
  }, [scrollRequest])

  // 보기 단위를 바꾸면 보던 날짜를 그대로 둔다(WP-889) — SVAR 는 가로 스크롤 px 만 남겨, 칸이 넓은 일 보기로 바꾸면
  // 몇 달 뒤가, 월 보기로 바꾸면 축 끝이 보였다. 바꾸기 직전 차트 가운데 날짜(viewCenterRef — 아래 오버레이 효과가 스크롤마다
  // 갱신)를 새 축에서도 가운데에 둔다. 왼쪽 끝 날짜로 맞추면 좁은 화면에서 주→일로 바꿀 때 보던 날짜가 오른쪽 밖으로 밀렸다.
  // 이 효과는 오버레이 효과보다 먼저 선언돼야 새 축으로 viewCenterRef 가 덮이기 전에 읽는다. 새 축은 SVAR 가 다음 프레임에 잰다.
  // 그 프레임에 SVAR 상태는 새 축이어도 DOM(차트 폭·스크롤)은 아직 이전 보기일 수 있다 — 일→월처럼 차트가 줄면 브라우저가 이전
  // 스크롤을 끝으로 잘라, SVAR 상태에 걸어 둔 자리와 DOM 이 어긋난 채 남았다(가운데에서 수백 px). 새 축이 DOM 에 반영될 때까지
  // 한 프레임씩 미룬 뒤(끝없이 기다리지 않게 RECENTER_MAX_FRAMES 까지), 상태와 DOM 에 같은 자리를 함께 건다 — 상태만 바꾸면
  // SVAR 가 DOM 에 다시 쓰지 않는 경우가 있었다. 같은 값이라 SVAR 가 상태로 DOM 을 덮어도 그대로다.
  const viewCenterRef = useRef<number | null>(null)
  const prevZoomRef = useRef(zoom)
  useEffect(() => {
    if (prevZoomRef.current === zoom) return
    prevZoomRef.current = zoom
    const center = viewCenterRef.current
    if (center == null) return
    const minUnit = minUnitOf(zoom)
    let frame = 0
    let waited = 0
    const recenter = () => {
      const api = apiRef.current
      const chartScales = api?.getState()._scales
      const scroller = containerRef.current?.querySelector<HTMLElement>('.wx-chart')
      // 간트가 잠깐 떨어져 있어도(api·축·스크롤 영역이 없는 프레임) 버리지 않고 다음 프레임에 다시 본다.
      const domReady =
        !!chartScales &&
        !!scroller &&
        chartScales.minUnit === minUnit &&
        Math.abs(scroller.scrollWidth - Math.max(chartScales.width, scroller.clientWidth)) <= 1
      if (!domReady && ++waited < RECENTER_MAX_FRAMES) {
        frame = requestAnimationFrame(recenter)
        return
      }
      if (!api || !chartScales || !scroller) return
      const msPerPixel = (chartScales.end.getTime() - chartScales.start.getTime()) / chartScales.width
      const left = (center - chartScales.start.getTime()) / msPerPixel - scroller.clientWidth / 2
      // DOM scrollLeft 만 바꾸면 SVAR 가 자기 상태의 scrollLeft 로 다시 덮는다 — 액션으로 상태를 옮기고 DOM 도 같은 값으로
      // 맞춘다(markScrolled).
      const target = Math.max(0, Math.min(left, chartScales.width - scroller.clientWidth))
      api.exec('scroll-chart', { left: target })
      markScrolled(api, containerRef.current)
    }
    frame = requestAnimationFrame(recenter)
    return () => cancelAnimationFrame(frame)
  }, [zoom])

  // 오늘 세로선 + 사이클 밴드 라벨 오버레이 — 스파이크 노트대로 `.wx-chart`(실 스크롤 컨테이너) 의
  // scroll 이벤트에서 순수 DOM transform 갱신(리액트 리렌더 없이 동기화, 성능 고려).
  useEffect(() => {
    const container = containerRef.current
    const api = apiRef.current
    if (!container || !api) return
    const scroller = container.querySelector<HTMLElement>('.wx-chart')
    if (!scroller) return

    let todayLeft = 0
    // 마지막으로 배치에 쓴 SVAR 축·차트 시작 X — 크기 관찰이 둘 다 그대로일 때(관찰 시작 직후 첫 알림 등) 다시 배치하지 않게.
    let laidOutScales: unknown = null
    let laidOutLeft = 0
    // 차트 가운데 날짜 계산용 — recompute 가 새 축으로 채운다.
    let axisStart = 0
    let axisMsPerPixel = 0
    // 차트 영역 왼쪽 끝(containerRef 기준) — 사이클 이름표를 이보다 왼쪽(그리드 표 위)에 그리지 않는다(WP-489).
    let chartLeft = 0
    const bandLefts = new Map<number, { left: number; width: number }>()
    // 마일스톤 오버레이 좌표(#648) — 묶음(WP-1047)마다 칩 폭과, 묶인 항목마다 날짜 X(lines — 마일스톤은 세로 점선, 버전은
    // 출시일 점)를 날짜순으로 둔다. 칩은 마지막(가장 늦은) 날짜 X 가운데에 서고, 차트 왼쪽에 걸리면 우측으로 밀어 둔다(applyTransform).
    // tail 은 버전 칩의 꼬리(▾) — 스크롤마다 찾지 않게 배치할 때 한 번 찾아 둔다.
    type LaneLayout = { date: string; lines: { id: number; x: number }[]; x: number; width: number; tail: HTMLElement | null }[]
    const milestoneLayout: LaneLayout = []
    // 버전 오버레이 좌표(WP-888) — 마일스톤과 같은 배치 규칙(placeLaneChips)을 쓴다.
    const versionLayout: LaneLayout = []

    const recompute = () => {
      const state = api.getState()
      const chartScales = state._scales
      if (!chartScales) return
      // 이 보기의 축이 그려졌으면 SVAR 가 쓰는 칸 폭과 넘긴 칸 폭의 비율을 남긴다(레인 칩 묶음의 하루 폭, WP-1047).
      if (chartScales.minUnit === minUnitOf(zoom)) {
        const ratio = (state.cellWidth ?? CELL_WIDTH_BY_ZOOM[zoom]) / CELL_WIDTH_BY_ZOOM[zoom]
        setAxisStretch((prev) => (prev?.zoom === zoom && prev.ratio === ratio ? prev : { zoom, ratio }))
      }
      const msPerPixel = (chartScales.end.getTime() - chartScales.start.getTime()) / chartScales.width
      const toOffset = (date: Date) => (date.getTime() - chartScales.start.getTime()) / msPerPixel
      axisStart = chartScales.start.getTime()
      axisMsPerPixel = msPerPixel
      // 오버레이는 containerRef 기준 absolute — `.wx-chart` 가 그리드 패널 뒤에서 시작하므로 그 시작 오프셋을 더한다.
      const baseLeft = scroller.getBoundingClientRect().left - container.getBoundingClientRect().left
      laidOutScales = chartScales
      laidOutLeft = baseLeft
      // 마일스톤 레인은 containerRef 와 같은 좌측 원점을 공유하는 sibling 이므로, 그리드/차트
      // 경계(baseLeft)에 맞춰 구분선을 그으면 아래 차트의 내부 경계선과 이어져 보인다. 이 경계는
      // 가로 스크롤과 무관하게 고정된 위치라 scrollLeft 보정이 필요 없다(칩/점선과의 차이점).
      if (milestoneDividerRef.current) {
        milestoneDividerRef.current.style.left = `${baseLeft}px`
      }
      if (versionDividerRef.current) {
        versionDividerRef.current.style.left = `${baseLeft}px`
      }
      if (cycleDividerRef.current) {
        cycleDividerRef.current.style.left = `${baseLeft}px`
      }
      chartLeft = baseLeft
      todayLeft = baseLeft + toOffset(new Date())
      // 기간이 겹치는 사이클은 이름표 줄을 나눈다(WP-489) — 줄 배정은 cycleLabelSlots(최대 CYCLE_LABEL_MAX_LANES 줄, WP-1439).
      // 접힌 사이클은 slot 이 없어 배치에서도 빠진다(띠 배경은 highlightTime 이 그대로 칠한다).
      // 이름표 폭은 접힌 사이클까지 덮는 slot.endDate 로 잡는다 — 자기 기간이 왼쪽 밖으로 지나가도 접힌 사이클이 보이는 동안
      // 이름표와 「+N」 이 차트 왼쪽 끝에 붙어 남는다.
      bandLefts.clear()
      for (const { cycle, lane, endDate } of cycleLabelSlots.values()) {
        const el = cycleBandLabelRefs.current.get(cycle.id)
        // 띠는 사이클 칸(WP-1642) 기준 — 위 여백 아래에 줄마다 줄 간격만큼 내려 놓는다.
        if (el) el.style.top = `${CYCLE_LANE_PAD_PX + lane * CYCLE_LANE_LINE_PX}px`
        const left = baseLeft + toOffset(parseISO(cycle.startDate))
        const width = baseLeft + toOffset(parseISO(endDate)) - left
        bandLefts.set(cycle.id, { left, width })
      }
      const xOf = (date: string) => baseLeft + toOffset(parseISO(date))
      const fillLayout = <T extends { id: number }>(
        layout: LaneLayout,
        clusters: { date: string; items: T[] }[],
        dateOf: (item: T) => string,
        chipRefs: Map<string, HTMLButtonElement>,
      ) => {
        layout.length = 0
        for (const { date, items } of clusters) {
          const chip = chipRefs.get(date)
          const lines = items.map((item) => ({ id: item.id, x: xOf(dateOf(item)) }))
          const tail = chip?.querySelector<HTMLElement>('[data-lane-tail]') ?? null
          layout.push({ date, lines, x: xOf(date), width: chip?.offsetWidth ?? 0, tail })
        }
      }
      // 묶음은 이미 날짜순이다(milestoneClusters·versionClusters) — 다시 정렬하지 않는다.
      fillLayout(milestoneLayout, milestoneClusters, milestoneDate, milestoneChipRefs.current)
      fillLayout(versionLayout, versionClusters, versionDate, versionChipRefs.current)
      applyTransform()
    }

    // 오버레이(오늘선·마일스톤 점선·버전 점·칩)의 「차트 안에 보이는가」 — 왼쪽 끝 x(뷰포트 기준)가 차트 왼쪽 가장자리 이상일 때만 보인다.
    // 모든 오버레이가 이 한 규칙을 쓴다(왼쪽 그리드 표 위에 걸치지 않게).
    const isInChart = (leftEdgeX: number) => leftEdgeX >= chartLeft
    const applyTransform = () => {
      const scrollLeft = scroller.scrollLeft
      if (axisMsPerPixel > 0) viewCenterRef.current = axisStart + (scrollLeft + scroller.clientWidth / 2) * axisMsPerPixel
      if (todayLineRef.current) {
        // 선은 2px 폭이라 가운데가 오늘 x 에 오게 왼쪽 끝을 1px 당긴다(-ml-px 대신 transform — 다른 오버레이와 같은 「왼쪽 끝 x」 기준).
        const todayEdgeX = todayLeft - scrollLeft - 1
        todayLineRef.current.style.transform = `translateX(${todayEdgeX}px)`
        // 차트 왼쪽(그리드 표 쪽)으로 스크롤돼 나가면 숨긴다 — 마일스톤 점선과 같은 isInChart 규칙. 안 숨기면 그리드 표 위에 파란 선이 남는다(WP-2201).
        todayLineRef.current.style.visibility = isInChart(todayEdgeX) ? '' : 'hidden'
      }
      for (const [id, { left, width }] of bandLefts) {
        const el = cycleBandLabelRefs.current.get(id)
        if (!el) continue
        // 차트 왼쪽 밖으로 스크롤된 부분은 잘라 낸다 — 이름표는 차트 왼쪽 끝에 붙고, 다 지나가면 숨긴다(WP-489).
        const start = left - scrollLeft
        const visibleLeft = Math.max(start, chartLeft)
        const visibleWidth = start + width - visibleLeft
        el.style.visibility = visibleWidth > 0 ? '' : 'hidden'
        el.style.transform = `translateX(${visibleLeft}px)`
        // 오른쪽 틈(CYCLE_BAND_GAP_PX, WP-1642)을 덜되, 아주 짧게 남은 띠도 1px 은 보이게 한다.
        el.style.width = `${visibleWidth > 0 ? Math.max(visibleWidth - CYCLE_BAND_GAP_PX, 1) : 0}px`
      }
      // 마일스톤은 사이클 이름표처럼 차트 영역 안에만 그린다(WP-861) — 마감일이 차트 왼쪽 밖으로 스크롤되면
      // 칩·점선을 숨겨 왼쪽 그리드 표 위에 겹치지 않게 하고, 마감일은 보이는데 칩만 걸치면 차트 왼쪽 끝에 붙인다.
      // 좌측 "마일스톤" 라벨 예약 폭보다 왼쪽으로도 밀리지 않는다(그리드가 좁을 때).
      const minChipLeft = Math.max(chartLeft, MILESTONE_LABEL_RESERVED_PX)
      // 칩 날짜끼리는 칩 폭 이상 떨어지게 묶었으므로(clusterLaneGroups, WP-1047) 칩은 제 날짜 가운데에 선다. 다만 차트
      // 왼쪽 끝에 붙인 칩은 오른쪽으로 옮겨져 다음 칩과 겹칠 수 있어, 그때만 직전 칩 오른쪽 +4px 로 민다(꼬리는 여전히 제 날짜).
      // 버전 레인도 같은 규칙을 쓰되 점선 대신 출시일 점을 옮긴다.
      const placeLaneChips = (
        layout: LaneLayout,
        chipRefs: Map<string, HTMLButtonElement>,
        markerRefs: Map<number, HTMLDivElement>,
      ) => {
        let prevRight = -Infinity
        for (const { date, lines, x, width, tail } of layout) {
          const lineX = x - scrollLeft
          const visible = isInChart(lineX)
          // 점선·점은 묶여도 항목마다 제 날짜에 둔다.
          for (const line of lines) {
            const marker = markerRefs.get(line.id)
            if (!marker) continue
            const markerX = line.x - scrollLeft
            marker.style.visibility = isInChart(markerX) ? '' : 'hidden'
            marker.style.transform = `translateX(${markerX}px)`
          }
          const chip = chipRefs.get(date)
          if (!chip) continue
          chip.style.visibility = visible ? '' : 'hidden'
          if (!visible) continue
          const left = Math.max(lineX - width / 2, minChipLeft, prevRight + 4)
          chip.style.transform = `translateX(${left}px)`
          // 꼬리(버전 칩, WP-1047)는 칩이 차트 왼쪽 끝에 붙어도 대표 날짜를 가리키게 그 X 로 옮긴다(테두리 1px 제외).
          if (tail) tail.style.transform = `translateX(${lineX - left - 1}px)`
          prevRight = left + width
        }
      }
      placeLaneChips(milestoneLayout, milestoneChipRefs.current, milestoneVlineRefs.current)
      placeLaneChips(versionLayout, versionChipRefs.current, versionDotRefs.current)
    }

    recompute()
    scroller.addEventListener('scroll', applyTransform)
    // 차트 폭이 바뀌면(첫 측정·창 크기) SVAR 가 축을 다시 잰다 — 고정 축이 차트보다 좁으면 칸을 늘린다(WP-1047). SVAR 가 새 축을
    // 상태에 둔 다음 프레임에 다시 배치해, 오버레이와 칩 묶음의 하루 폭이 늘어난 축을 따르게 한다.
    let resizeFrame = 0
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(() => {
        const left = scroller.getBoundingClientRect().left - container.getBoundingClientRect().left
        if (api.getState()._scales !== laidOutScales || left !== laidOutLeft) recompute()
      })
    })
    resizeObserver.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', applyTransform)
      resizeObserver.disconnect()
      cancelAnimationFrame(resizeFrame)
    }
  }, [cycleLabelSlots, zoom, tasks, milestoneClusters, versionClusters])

  // 이슈 막대 상태별 색상(#639) — SVAR 는 task 필드 기반 className/style 주입 API 가 없어(스파이크 노트),
  // 렌더된 `.wx-bar` DOM 노드에 직접 CSS 변수를 주입한다. `--wx-gantt-task-color`(기본 배경)와
  // `--wx-gantt-task-fill-color`(progress 오버레이 배경, DONE=100% 라 전면 노출)를 모두 덮어써야
  // 완료 이슈 막대가 실제로 success 색으로 보인다. SVAR(내부 Svelte 렌더러)가 자체 리렌더 시 bar
  // 엘리먼트의 style 속성을 통째로 다시 쓰기 때문에(마운트 직후 1회 주입만으로는 씻겨나감),
  // MutationObserver 로 재적용한다 — 이미 값이 같으면 재기록을 skip 해 무한 루프를 막는다.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    // 바깥 라벨 글자 폭 측정용 Range — 효과 범위에서 한 번만 만들어 콜백마다 재사용한다.
    const range = document.createRange()
    const applyColors = () => {
      // 좁은 막대의 바깥 라벨(WP-2201) — 글자 폭이 막대 안쪽 폭을 넘으면 data-label-outside 를 단다.
      // 읽기(측정)를 먼저 모두 끝내고 쓰기는 맨 끝에서 몰아 한다 — 번갈아 하면 막대 수만큼 동기 리플로우가 난다.
      // 값이 같으면 건드리지 않아 옵저버 루프를 막는다(#649).
      const labelUpdates: { el: HTMLElement; outside: 'true' | null }[] = []
      for (const el of container.querySelectorAll<HTMLElement>('.wx-bar:not(.wx-milestone)')) {
        const label = el.querySelector<HTMLElement>('.wx-content')
        // 숨긴 막대(display:none — 미정·막대 없음·에픽 없음)는 폭이 0 이라 재지 않는다.
        if (!label || el.clientWidth === 0) continue
        range.selectNodeContents(label)
        const outside = range.getBoundingClientRect().width > el.clientWidth - LABEL_INSET_PX ? 'true' : null
        labelUpdates.push({ el, outside })
      }
      for (const bar of bars) {
        const color = STATUS_BAR_COLOR[bar.status]
        // data-task-id 는 이슈 번호와 정확히 일치해야 한다 — 이전의 접미사 매칭($=)은 번호 5 가
        // 번호 25(에픽 자식)의 접미사라 둘 다 매칭돼 querySelector 가 같은 막대를 반환, 서로 다른
        // 상태색을 번갈아 덮어쓰며 MutationObserver 무한 루프 → 렌더러 프리즈를 일으켰다(#649 회귀).
        // SVAR 는 숫자 task id 를 접두어 없이 그대로(문자열 id 만 ':' 접두) 렌더하므로 정확 매칭이 맞다.
        const el = container.querySelector<HTMLElement>(`.wx-bar[data-task-id="${bar.issueNumber}"]`)
        if (!el || el.style.getPropertyValue('--wx-gantt-task-color') === color) continue
        el.style.setProperty('--wx-gantt-task-color', color)
        el.style.setProperty('--wx-gantt-task-fill-color', color)
      }
      // 얇은 막대 변수(WP-249)도 같은 이유로 여기서 재적용한다. 요약 막대 전부를 돌며 값이 없어진 막대는 지운다 —
      // 에픽 막대 자체가 그대로면 SVAR 가 style 을 다시 쓰지 않아 옛 변수가 남는다. 다른 값만 써서 옵저버 루프를 막는다.
      // SVAR 는 문자열 id 에 ':' 접두를 붙여 렌더하므로 떼고 정확 매칭한다(접미사 매칭은 #649 회귀 전례).
      for (const el of container.querySelectorAll<HTMLElement>('.wx-bar.wx-summary')) {
        const id = (el.dataset.taskId ?? '').replace(/^:/, '')
        const values = rollupValuesByTaskId.get(id) ?? NO_ROLLUP_VALUES
        ROLLUP_VARS.forEach((name, i) => {
          if (el.style.getPropertyValue(name) === values[i]) return
          if (values[i]) el.style.setProperty(name, values[i])
          else el.style.removeProperty(name)
        })
        // 완료·취소 에픽 표시(WP-247) — 색은 CSS 가 data-epic-status 로 칠한다. 값이 같으면 건드리지 않아 옵저버 루프를 막는다.
        const status = epicStatusByTaskId.get(id) ?? null
        if ((el.dataset.epicStatus ?? null) !== status) {
          if (status) el.dataset.epicStatus = status
          else delete el.dataset.epicStatus
        }
        // 에픽 진행률 변수(WP-2201) — 값이 같으면 건드리지 않고, 없어지면 지운다(옵저버 루프 방지).
        const progress = epicProgressByTaskId.get(id)
        const progressValue = progress === undefined ? '' : `${progress}%`
        if (el.style.getPropertyValue('--epic-progress') !== progressValue) {
          if (progressValue) el.style.setProperty('--epic-progress', progressValue)
          else el.style.removeProperty('--epic-progress')
        }
        // 지연 표시(WP-2201) — 지연일 때만 data-epic-delayed="true", 아니면 속성 제거. 같은 값이면 건드리지 않는다.
        const delayed = epicDelayedTaskIds.has(id) ? 'true' : null
        if ((el.dataset.epicDelayed ?? null) !== delayed) {
          if (delayed) el.dataset.epicDelayed = delayed
          else delete el.dataset.epicDelayed
        }
        // 에픽 색(WP-1017) — 상태와 같은 방식(속성 + CSS), 같은 값이면 건드리지 않는다.
        const color = epicColorByTaskId.get(id) ?? null
        if ((el.dataset.epicColor ?? null) !== color) {
          if (color) el.dataset.epicColor = color
          else delete el.dataset.epicColor
        }
      }
      // 쓰기 단계 — 값이 다를 때만 기록해 옵저버 루프를 막는다(#649).
      for (const { el, outside } of labelUpdates) {
        if ((el.dataset.labelOutside ?? null) !== outside) {
          if (outside) el.dataset.labelOutside = outside
          else delete el.dataset.labelOutside
        }
      }
    }
    applyColors()
    // 막대와 무관한 변경(오늘선·마일스톤 점선 style, 스크롤에 따른 표 행·휴일 칸 재그림)은 건너뛴다 — 안 건너뛰면 스크롤마다
    // 모든 막대의 폭·라벨 폭을 강제 레이아웃으로 잰다. 막대 자체(또는 안쪽)가 바뀌거나 막대가 추가·제거될 때만 다시 적용한다.
    const isBarNode = (n: Node) => n instanceof Element && (n.matches('.wx-bar') || n.querySelector('.wx-bar') !== null)
    const observer = new MutationObserver((records) => {
      const relevant = records.some(
        (r) =>
          (r.target instanceof Element && r.target.closest('.wx-bar') !== null) ||
          [...r.addedNodes, ...r.removedNodes].some(isBarNode),
      )
      if (relevant) applyColors()
    })
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    })
    return () => observer.disconnect()
  }, [bars, tasks, rollupValuesByTaskId, epicStatusByTaskId, epicColorByTaskId, epicProgressByTaskId, epicDelayedTaskIds])

  // 의존성 모순 링크 강조(#669) — SVAR 는 링크별 커스텀 className/color 주입 API 가 없어(바 색상과
  // 동일한 제약, 위 STATUS_BAR_COLOR 이펙트 참조) `data-link-id` 를 가진 <g> 안의 `.wx-line-draw`
  // 스트로크를 destructive 시맨틱 토큰으로 직접 덮어쓴다. SVAR 재렌더가 style 을 씻어내므로
  // MutationObserver 로 재적용.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const applyLinkColors = () => {
      for (const link of links) {
        // SVAR 는 문자열 id 에 내부적으로 ':' 접두를 붙여 렌더한다(setID, 스파이크 노트 미기재 —
        // #669 구현 중 실측). link.id 는 `dep-{from}-{to}-{index}` 형태로 항목마다 유일해
        // 접미(ends-with) 매칭으로 접두사 유무와 무관하게 안전하게 식별 가능하다.
        const el = container.querySelector<SVGPolylineElement>(
          `g[data-link-id$="${link.id}"] polyline.wx-line-draw`,
        )
        if (!el) continue
        const color = link.contradictory ? 'var(--destructive)' : ''
        if (el.style.stroke === color) continue
        el.style.stroke = color
      }
    }
    applyLinkColors()
    const observer = new MutationObserver(applyLinkColors)
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    })
    return () => observer.disconnect()
  }, [links])

  // 클릭 X 좌표(스크롤 보정 포함) → 'yyyy-MM-dd' 날짜 문자열. 이슈 빈 레인 클릭(생성)과
  // 마일스톤 레인 빈곳 클릭(생성) 이 동일 좌표계를 공유하므로 함수로 추출해 재사용한다(#648).
  const dateFromClientX = (clientX: number): string | null => {
    const api = apiRef.current
    const container = containerRef.current
    if (!api || !container) return null
    const scroller = container.querySelector<HTMLElement>('.wx-chart')
    if (!scroller) return null
    const scales = api.getState()._scales
    if (!scales) return null
    const rect = scroller.getBoundingClientRect()
    const rawOffsetX = clientX - rect.left + scroller.scrollLeft
    // 마일스톤 레인 좌측(그리드 패널 폭 구간, "마일스톤" 라벨 근처)을 클릭하면 rawOffsetX 가
    // 음수가 될 수 있어(음수 * msPerPixel → 1970년 이전 날짜) scales 범위로 클램프한다.
    const offsetX = Math.max(0, Math.min(rawOffsetX, scales.width))
    const msPerPixel = (scales.end.getTime() - scales.start.getTime()) / scales.width
    return format(new Date(scales.start.getTime() + offsetX * msPerPixel), 'yyyy-MM-dd')
  }

  // 마일스톤 레인 빈곳 클릭 → 생성 다이얼로그(레인 클릭 경로). 마일스톤 관리 권한이 없으면 비활성.
  const handleLaneClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!canEditMilestones) return
    const date = dateFromClientX(event.clientX)
    if (date) onLaneClick(date, (event.target as HTMLElement).getBoundingClientRect())
  }

  // 눈금 빈 레인 클릭(인라인 생성) 은 SVAR 액션에 대응 항목이 없어(스파이크 노트 확인)
  // 스크롤 컨테이너(`.wx-chart`, 스파이크 노트의 셀렉터)에 네이티브 클릭 리스너를 붙여
  // 클릭 좌표 → 날짜를 직접 계산한다. 마일스톤 관리 권한이 없으면 인라인 생성을 막는다.
  useEffect(() => {
    const container = containerRef.current
    const api = apiRef.current
    if (!container || !api || !canEditMilestones) return
    const scroller = container.querySelector<HTMLElement>('.wx-chart')
    if (!scroller) return
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.wx-bar')) return // 막대 클릭은 onSelectTask 가 처리
      const date = dateFromClientX(event.clientX)
      if (date) onLaneClick(date, target.getBoundingClientRect())
    }
    scroller.addEventListener('click', handleClick)
    return () => scroller.removeEventListener('click', handleClick)
  }, [onLaneClick, canEditMilestones])

  // 행 열기 — 마우스 선택(onSelectTask)과 키보드 Enter(useTimelineGridKeyboard)가 함께 쓴다.
  const openTask = (id: string | number) => {
    if (typeof id === 'number') {
      onBarClick(id)
      return
    }
    // 미정 하위 행(undated-{번호}) → 해당 이슈 상세로 이동. 아래 그룹 타입 가드가 string 을 좁히므로 먼저 본다.
    if (id.startsWith(UNDATED_ID_PREFIX)) {
      onBarClick(Number(id.slice(UNDATED_ID_PREFIX.length)))
      return
    }
    // 그룹(에픽) 행 = 에픽 이슈 상세로 이동. no-epic 가상 그룹은 이동 대상이 없어 무시.
    if (!isGroupTaskId(id)) return
    const key = groupKeyFromTaskId(id)
    const group = groups.find((g) => g.key === key)
    if (group?.epicNumber != null) onBarClick(group.epicNumber, group.epicProjectKey)
  }
  useTimelineGridKeyboard(containerRef, apiRef, openTask)
  useTimelineGridA11y(containerRef)

  return (
    <div className="flex h-full w-full flex-col">
      {/* 범례(WP-2201) — 막대 표시(진행률·하위 일정 범위·기간 초과·지연·오늘·마일스톤)를 간트 위 오른쪽 한 줄로 알린다. */}
      <TimelineLegend />
      {/* 마일스톤 레인(#648) — 이슈 행과 분리된 상단 고정 스트립. 시간축과 같은 좌표계를 쓰며
          위 effect 가 `.wx-chart` 스크롤에 맞춰 칩/점선 transform 을 동기화한다(오늘선과 동일 패턴). */}
      <div
        data-testid="milestone-lane"
        className="bg-primary/10 relative h-8 shrink-0 overflow-hidden border-b"
        onClick={handleLaneClick}
      >
        <span className="text-primary/70 absolute top-1/2 left-3 -translate-y-1/2 text-xs font-semibold tracking-wider uppercase">
          마일스톤
        </span>
        {/* 그리드/차트 경계 구분선 — 아래 차트의 내부 경계선과 이어지도록 baseLeft 위치에 고정(스크롤 무관). */}
        <div
          ref={milestoneDividerRef}
          data-testid="milestone-lane-divider"
          className="border-border pointer-events-none absolute inset-y-0 w-0 border-l"
        />
        {milestoneClusters.map((group) => (
          <LaneGroupChip
            key={group.date}
            kind="milestone"
            group={group}
            chipRefs={milestoneChipRefs}
            // 관리 권한이 없으면 누를 것이 없는 버튼으로 남기지 않는다 — 포커스·스크린리더에서 빠지게 비활성(WP-1008).
            disabled={!canEditMilestones}
            className="bg-primary text-primary-foreground absolute top-1 flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium"
            icon={<Diamond className="h-3 w-3" aria-hidden="true" />}
            dateOf={milestoneDate}
            onPick={onMilestoneClick}
          />
        ))}
      </div>
      {/* 버전 레인(WP-888) — 마일스톤 레인 아래 별도 스트립. 마일스톤과 다른 색(info 토큰)의 ▲ 칩만 그린다(세로 점선 없음, WP-1047).
          빈 곳 클릭 동작은 없고(마일스톤 만들기와 섞이지 않게), 칩 클릭은 버전 상세로 이동한다. 표시할 버전이 없으면 레인을 그리지 않는다. */}
      {versions.length > 0 && (
        <div
          data-testid="version-lane"
          // 칩 줄 아래에 출시일 점 줄을 두려고 마일스톤 레인(h-8)보다 조금 높다(WP-1047).
          className="bg-info-subtle relative h-9 shrink-0 overflow-hidden border-b"
        >
          <span className="text-info-text absolute top-1/2 left-3 -translate-y-1/2 text-xs font-semibold tracking-wider uppercase">
            버전
          </span>
          <div
            ref={versionDividerRef}
            data-testid="version-lane-divider"
            className="border-border pointer-events-none absolute inset-y-0 w-0 border-l"
          />
          {/* 출시일 점(WP-1047) — 버전마다 정확한 출시일에 하나. 출시됨은 테두리 점, 미출시는 채운 점(칩과 같은 구분). */}
          {versions.map((v) => (
            <div
              key={v.id}
              ref={(el) => {
                if (el) versionDotRefs.current.set(v.id, el)
                else versionDotRefs.current.delete(v.id)
              }}
              data-testid={`version-dot-${v.id}`}
              className={cn(
                'border-info pointer-events-none absolute bottom-px left-0 -ml-0.75 size-1.5 rounded-full border',
                v.status === 'RELEASED' ? 'bg-background' : 'bg-info',
              )}
            />
          ))}
          {versionClusters.map((group) => (
            <LaneGroupChip
              key={group.date}
              kind="version"
              group={group}
              tail
              chipRefs={versionChipRefs}
              // 출시됨은 채우지 않은 테두리 칩으로 미출시와 구분한다 — 묶음은 칩 이름인 가장 최신 버전의 상태를 따른다(WP-1047).
              className={cn(
                'border-info absolute top-0.5 flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium',
                group.items[group.items.length - 1].status === 'RELEASED' ? 'text-info-text bg-background' : 'bg-info text-info-foreground',
              )}
              icon={<Triangle className="h-3 w-3" aria-hidden="true" />}
              dateOf={versionDate}
              // 묶음에 출시됨·미출시가 섞일 수 있어 목록 항목마다 상태를 적는다.
              itemNote={(v) => (v.status === 'RELEASED' ? '출시됨' : '미출시')}
              onPick={(id) => onVersionClick?.(id)}
            />
          ))}
        </div>
      )}
      {/* 사이클 칸(WP-1642) — 마일스톤·(버전) 칸 아래, 간트 위 별도 스트립. 사이클마다 기간만큼 늘어나는 띠로 이름을 보인다.
          예전에는 이름표를 간트 첫 행 위에 겹쳐 그려, 겹치는 사이클의 둘째 줄이 첫 행 에픽 막대를 덮었다. 사이클이 없으면 칸을 그리지 않는다.
          띠 가로 위치·폭·좌측 끝 자르기는 위 effect 가 `.wx-chart` 스크롤에 맞춰 갱신하고, 날짜 배경(highlightTime)은 차트 본문에 그대로 둔다. */}
      {cycles.length > 0 && (
        <div
          data-testid="cycle-lane"
          className="relative shrink-0 overflow-hidden border-b"
          style={{ height: CYCLE_LANE_PAD_PX * 2 + cycleLaneCount * CYCLE_LANE_LINE_PX }}
        >
          <span className="text-muted-foreground absolute top-1/2 left-3 -translate-y-1/2 text-xs font-semibold tracking-wider uppercase">
            사이클
          </span>
          <div
            ref={cycleDividerRef}
            data-testid="cycle-lane-divider"
            className="border-border pointer-events-none absolute inset-y-0 w-0 border-l"
          />
          {/* 사이클 띠 — 줄이 모자라 접힌 사이클(WP-1439)은 그리지 않고, 접혀 들어온 띠 뒤에 「+N」 을 붙인다. 이름이 길면 말줄임. */}
          {[...cycleLabelSlots.values()].map(({ cycle, folded }) => (
            <div
              key={cycle.id}
              ref={(el) => {
                if (el) cycleBandLabelRefs.current.set(cycle.id, el)
                else cycleBandLabelRefs.current.delete(cycle.id)
              }}
              data-testid="timeline-cycle-band"
              className="border-border bg-muted/60 text-foreground/80 pointer-events-none absolute left-0 flex h-4.5 items-center gap-1 overflow-hidden rounded-sm border px-1.5 text-xs"
            >
              <span className="min-w-0 truncate">{cycle.name}</span>
              {folded.length > 0 && <CycleFoldedMore folded={folded} />}
            </div>
          ))}
        </div>
      )}
      {/* timeline-gantt-root 는 timeline-gantt.css 오버라이드의 스코프 앵커(#646) */}
      <div
        ref={containerRef}
        className="timeline-gantt-root relative min-h-0 flex-1 overflow-hidden"
        // 행 높이를 CSS(줄무늬 주기)와 공유한다 — 한 곳(ROW_HEIGHT_PX)에서만 정한다.
        style={{ '--timeline-row-h': `${ROW_HEIGHT_PX}px` } as CSSProperties}
      >
        {/* 오늘 세로선 — `.wx-chart` 스크롤에 맞춰 위 effect 가 transform 을 직접 갱신한다.
            파랑(primary) 2px — 빨강은 지연·기간 초과만 뜻하게 한다(WP-2201). 가운데가 오늘 x 에 오게 effect 가 왼쪽 끝을 1px 당겨 둔다.
            층 순서 줄무늬 < 오늘선 < 막대 — 간트 본문(SVAR 의 sticky 래퍼)이 따로 쌓임 맥락을 만들어 막대 z-index 로는 이 선 위로
            올라오지 못한다. 그래서 이 선을 z-0 으로 두어 뒤에 오는 간트 본문(같은 층, 문서 순서상 나중)이 위에 그려지게 하고,
            간트 본문 안 줄무늬는 배경색만 옅게 칠해 선이 비쳐 보인다. */}
        <div
          ref={todayLineRef}
          data-testid="timeline-today-line"
          className="pointer-events-none absolute inset-y-0 left-0 z-0 w-0.5 bg-primary"
        />
        {/* 마일스톤 마감일 세로 점선(#648) — 칩이 충돌로 밀려도 실제 마감 위치는 이 점선이 정확히 보장한다. */}
        {milestones.map((m) => (
          <div
            key={m.id}
            ref={(el) => {
              if (el) milestoneVlineRefs.current.set(m.id, el)
              else milestoneVlineRefs.current.delete(m.id)
            }}
            data-testid={`milestone-vline-${m.id}`}
            className="border-primary pointer-events-none absolute inset-y-0 left-0 z-10 w-0 border-l-2 border-dashed"
          />
        ))}
        {/*
          의존 화살표는 1차 표시 전용(스펙) — SVAR 가 막대 hover 시 좌우에 렌더하는
          링크 생성용 원형 핸들(.wx-link.wx-target)만 숨긴다. 실제 화살표 경로는
          별도 SVG(svg.wx-links)라 이 규칙과 겹치지 않음 — 화살표는 그대로 보인다.
        */}
        <style>{'.wx-link.wx-target { display: none !important; }'}</style>
        {/* SVAR의 실제 prop명은 소문자 readonly — camelCase readOnly로 변경하면 동작하지 않음 */}
        {/* Willow/WillowDark 래퍼 — 테마 CSS 변수 주입(막대 색상 등), fonts=false 로 앱 폰트 스택 유지 */}
        <ThemeWrapper fonts={false}>
          <Gantt
            ref={(api) => {
              apiRef.current = api
              // 같은 api 인스턴스에는 한 번만 구독한다(subscribedGanttApis) — 이 콜백은 렌더마다 null → api 로 다시 불린다.
              if (!api || subscribedGanttApis.has(api)) return
              subscribedGanttApis.add(api)
              // SVAR 트리 토글(그리드 화살표 클릭) → 접힘 상태를 페이지로 보고(#649).
              // api.on 은 액션 스트림 구독 — 그룹 행(문자열 id)만 걸러 onToggleGroup 호출.
              api.on('open-task', (ev: { id: unknown; mode: boolean }) => {
                if (isGroupTaskId(ev.id)) onToggleGroupRef.current(groupKeyFromTaskId(ev.id), ev.mode)
              })
              // 목록 정렬 기억(WP-3027) — 머리글 클릭 등 'sort-tasks' 가 불릴 때마다 {key, order} 를 ref 에 둔다.
              // add(Ctrl/Cmd 클릭)면 SVAR 스토어 규칙대로 같은 key 는 방향만 바꾸고 없으면 덧붙이며, 아니면 그 한 열로 바꾼다.
              // on(뒤)이 아니라 intercept(앞)로 받아 activeGridSort 에도 넣는다 — 시작일·기간 비교 함수가 이번 방향을 읽는다(리뷰 후속).
              api.intercept('sort-tasks', (ev: { key: string; order: 'asc' | 'desc'; add?: boolean }) => {
                const next = { key: ev.key, order: ev.order }
                const prev = sortRef.current
                if (!ev.add) sortRef.current = [next]
                else if (prev.some((p) => p.key === ev.key)) sortRef.current = prev.map((p) => (p.key === ev.key ? next : p))
                else sortRef.current = [...prev, next]
                activeGridSort = sortRef.current
              })
              // 폭을 재기 전이라 남겨 둔 스크롤은 폭이 재지면 건다(WP-3452). 남은 날짜가 없으면 아무것도 하지 않는다 —
              // 창 크기를 바꿔도 사용자가 옮긴 자리가 그대로다.
              const applyPendingScroll = () => {
                if (scrollRef.current.date) applyScroll(scrollRef.current, apiRef, containerRef)
              }
              api.on('resize-chart', applyPendingScroll)
              // 첫 진입 스크롤이 api 보다 먼저 와 남아 있으면 이제 건다(applyScroll).
              applyPendingScroll()
            }}
            tasks={tasks}
            links={links}
            scales={scales}
            // 칸 폭 — 주·월은 SVAR 기본 폭과 같은 값(지금까지의 모양)이고, 레인 칩 묶음의 하루 폭과 같은 표에서 온다.
            cellWidth={CELL_WIDTH_BY_ZOOM[zoom]}
            // 축을 자를 때만 고정 범위(autoScale 끔) — SVAR 는 start·end 가 둘 다 있고 autoScale 이 꺼져야 그 범위를 쓴다.
            {...(axis ? { start: axis.start, end: axis.end, autoScale: false } : {})}
            columns={GRID_COLUMNS}
            readonly={readOnly}
            // 행 40px·스케일 36px — Jira 급 밀도(#646). 제목 잘림 해소, 4px 그리드 준수
            cellHeight={ROW_HEIGHT_PX}
            scaleHeight={36}
            highlightTime={highlightTime}
            onUpdateTask={(ev) => {
              if (ev.inProgress) return // 드래그 진행중 중간 이벤트는 무시하고 확정 시점만 저장
              const { id, task } = ev
              if (typeof id === 'number' && task.start && task.end) {
                onBarChange(id, {
                  startDate: format(task.start, 'yyyy-MM-dd'),
                  dueDate: format(addDays(task.end, -1), 'yyyy-MM-dd'),
                }).catch(() => setSaveFailures((n) => n + 1)) // 에러 안내는 호출부(mutation) 몫
              }
            }}
            onSelectTask={(ev) => {
              if (ev.id) openTask(ev.id)
            }}
          />
        </ThemeWrapper>
      </div>
    </div>
  )
}

/** 레인 칩 한 개가 그리는 묶음 — 같은 날짜의 마일스톤 또는 버전(WP-1027). */
interface LaneGroupChipProps<T extends { id: number; name: string }> {
  kind: 'milestone' | 'version'
  /** date 는 칩이 서는(가장 늦은) 날짜, firstDate 는 묶음의 가장 이른 날짜(WP-1047) — 다르면 화면에서 겹쳐 묶인 것이다. */
  group: LaneChipCluster<T>
  /** 배치 effect 가 날짜로 칩을 찾아 옮긴다 — 마운트·언마운트 때 등록·해제. */
  chipRefs: RefObject<Map<string, HTMLButtonElement>>
  /** 고를 권한이 없을 때 — 하나짜리 칩은 비활성, 묶음은 목록은 열어 이름을 보되 항목을 비활성으로 둔다. */
  disabled?: boolean
  className: string
  icon: ReactNode
  /** 칩 아래 꼬리(▾)로 대표 날짜를 가리킬지(버전, WP-1047) — 위치는 배치 effect 가 정한다. */
  tail?: boolean
  /** 항목의 날짜 — 묶음이 여러 날짜에 걸치면(WP-1047) 목록 항목마다 날짜를 덧붙인다. */
  dateOf: (item: T) => string
  /** 목록 항목 옆에 덧붙일 말(버전의 출시 상태 등). */
  itemNote?: (item: T) => string
  /** 항목 하나를 골랐을 때 — 마일스톤은 편집 팝오버(칩 위치 기준), 버전은 상세 이동. */
  onPick: (id: number, rect: DOMRect) => void
}

/**
 * 마일스톤·버전 레인 칩(WP-1027) — 묶음의 가장 늦은 날짜(마일스톤은 점선, 버전은 출시일 점) 위에 하나만 그린다. 항목이 하나면 누르면 바로 그 항목으로 가고,
 * 여럿이면 마지막 이름에 나머지 개수(「c +2」)를 보이고 누르면 그 묶음의 목록(최신 순)이 열려 하나를 고른다.
 * 화면에서 가까운 다른 날짜도 한 묶음이 될 수 있어(WP-1047) 칩은 묶음의 가장 늦은 날짜 위에 선다.
 * 테스트 id 는 하나일 때 기존(`milestone-chip-<id>`)을 지키고, 묶음은 `<kind>-chip-group-<날짜>` 다.
 */
function LaneGroupChip<T extends { id: number; name: string }>({
  kind,
  group,
  chipRefs,
  disabled,
  className,
  icon,
  tail,
  dateOf,
  itemNote,
  onPick,
}: LaneGroupChipProps<T>) {
  const tailEl = tail ? (
    <span
      data-lane-tail
      aria-hidden="true"
      className="border-t-info pointer-events-none absolute top-full left-0 -ml-[5px] border-x-[5px] border-t-[5px] border-x-transparent"
    />
  ) : null
  // 목록이 닫히면(고름·Esc·바깥 클릭 모두) 포커스는 Radix 기본대로 칩으로 돌아간다 — 하나짜리 칩을 눌러 편집 팝오버를 연
  // 때와 같은 자리다. 편집 팝오버는 포커스를 가져가지 않아, 막으면 키보드 사용자의 포커스가 <body> 로 빠졌다(PR #930 리뷰).
  const chipRef = useRef<HTMLButtonElement | null>(null)
  const [first] = group.items
  const kindLabel = kind === 'milestone' ? '마일스톤' : '버전'
  const setRef = (el: HTMLButtonElement | null) => {
    chipRef.current = el
    if (el) chipRefs.current.set(group.date, el)
    else chipRefs.current.delete(group.date)
  }
  if (group.items.length === 1) {
    return (
      <button
        type="button"
        ref={setRef}
        data-testid={`${kind}-chip-${first.id}`}
        disabled={disabled}
        className={className}
        onClick={(e) => {
          e.stopPropagation() // 레인 빈곳 클릭(마일스톤 생성)과 분리 — 칩 클릭은 그 항목만 연다.
          onPick(first.id, e.currentTarget.getBoundingClientRect())
        }}
      >
        {icon}
        <span className="max-w-40 truncate">{first.name}</span>
        {tailEl}
      </button>
    )
  }
  const names = group.items.map((item) => item.name)
  const label = laneGroupLabelParts(names)
  const spansDates = group.firstDate !== group.date
  // 날짜 표기는 아젠다 목록과 같은 범위 포매터(올해가 아니면 연도까지).
  const dateLabel = formatDateRangeMonthDay(group.firstDate, group.date, '', { collapseSameDay: true })
  // 목록 항목 옆 말 — 여러 날짜에 걸친 묶음이면 날짜를 앞에 둔다.
  const noteOf = (item: T) =>
    [spansDates ? formatDateOnlyMonthDay(dateOf(item)) : null, itemNote?.(item)].filter(Boolean).join(' · ')
  const summary = `${dateLabel} · ${kindLabel} ${names.length}개`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          ref={setRef}
          data-testid={`${kind}-chip-group-${group.date}`}
          // 접근 이름은 보이는 문구로 시작한다(음성 조작이 「출시 +1」로 부를 수 있게) — 날짜·개수는 뒤에 덧붙인다.
          aria-label={`${label.name} ${label.rest}, ${summary}`}
          className={className}
          onClick={(e) => e.stopPropagation()}
        >
          {icon}
          <span className="max-w-40 truncate">{label.name}</span>
          {/* 이름이 길어 말줄임돼도 묶음임이 보이게 「+N」은 따로 둔다. */}
          <span className="shrink-0">{label.rest}</span>
          {tailEl}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // 메뉴는 포털이지만 React 이벤트는 레인까지 올라간다 — 레인 빈곳 클릭(마일스톤 생성)으로 새지 않게 막는다.
        onClick={(e) => e.stopPropagation()}
      >
        <DropdownMenuLabel className="text-muted-foreground text-xs">{summary}</DropdownMenuLabel>
        {/* 최신 순(WP-1047) — 칩 이름인 가장 최신 항목이 맨 위에 온다. */}
        {[...group.items].reverse().map((item) => {
          const note = noteOf(item)
          return (
          <DropdownMenuItem
            key={item.id}
            data-testid={`${kind}-chip-item-${item.id}`}
            disabled={disabled}
            onSelect={() => {
              // 칩이 다시 그려져 위치를 모르면 팝오버를 화면 구석에 띄우지 않고 고르기를 접는다.
              const rect = chipRef.current?.getBoundingClientRect()
              if (!rect) return
              onPick(item.id, rect)
            }}
          >
            {icon}
            <span className="truncate">{item.name}</span>
            {note && <span className="text-muted-foreground ml-auto pl-3 text-xs">{note}</span>}
          </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * 접힌 사이클 「+N」(WP-1439) — 마우스·키보드는 툴팁, 터치는 탭 팝오버(IconHint)로 접힌 사이클 이름을 보인다.
 * 화면 읽기 프로그램에는 숨긴 글자로 「사이클 N개 더: 이름…」 을 함께 읽힌다(IconHint 가 aria-label 을 받지 않아서).
 */
function CycleFoldedMore({ folded }: { folded: TimelineCycleBand[] }) {
  const names = folded.map((c) => c.name).join(', ')
  return (
    <IconHint label={names}>
      {/* 띠 본문은 포인터를 통과시키고 「+N」 만 받는다(pointer-events-auto) — 접힌 사이클 이름을 호버·키보드·탭으로 볼 수 있게.
          띠는 간트 위 사이클 칸에 있어(WP-1642) 이슈 막대와 겹치지 않으므로 막대 클릭을 가리지 않는다.
          포인터 이벤트는 이 칸에서 IconHint 의 트리거로 올라가 툴팁·팝오버를 연다. */}
      <span
        data-testid="timeline-cycle-band-more"
        className="pointer-events-auto rounded-sm bg-muted px-1 font-medium text-foreground"
      >
        +{folded.length}
      </span>
      <span className="sr-only">{`사이클 ${folded.length}개 더: ${names}`}</span>
    </IconHint>
  )
}
