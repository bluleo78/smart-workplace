// 사이클 순수 규칙 — 목록 모바일 행 2줄째 문구(CyclesPage)·폼 기간 검증(CycleFormDialog). WP-412 에서 컴포넌트 밖으로 분리.
import type { CycleProgress, CycleResponse } from '@/types/cycle'

import { formatDateRangeMonthDay } from './formatters'
import { completionPct } from './progress'
import { formatMinutes, formatMinutesShort, MAX_ESTIMATE_MINUTES, parseDuration } from './timeTracking'

/**
 * 사이클 이름 상한 — 서버 CreateCycleRequest.name·CycleCompleteRequest.newCycleName 의 @Size(max = 60)(다듬은 뒤 길이)와 같다.
 * 사이클 폼(WP-687)과 완료 창의 새 사이클 이름이 함께 쓴다 — 서버 상한이 바뀌면 여기 한 곳만 고친다.
 */
export const CYCLE_NAME_MAX = 60

/** 진행 집계가 아직 없을 때의 대체 값(WP-2308) — 모두 0. 화면·테스트 픽스처가 같은 모양을 쓰게 한다. */
export function emptyCycleProgress(cycleId: number): CycleProgress {
  return { cycleId, total: 0, done: 0, byStatus: {}, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }
}

/**
 * 모바일 사이클 행 2줄째 — 「날짜 · 진행」(상태는 1줄째 배지에만, R2).
 * 한쪽 날짜만 있으면 열린 범위(「10월 13일 ~」·「~ 10월 31일」)로, 둘 다 없으면 「—」. 이슈가 0건이면 퍼센트 대신 「이슈 없음」.
 */
export function cycleMetaText(
  c: Pick<CycleResponse, 'startDate' | 'endDate' | 'capacityMinutes'>,
  p: CycleProgress | undefined,
): string {
  const range = formatDateRangeMonthDay(c.startDate, c.endDate, '—', { openEnded: true })
  const total = p?.total ?? 0
  const progress = p && total > 0 ? `${completionPct(p.done, total)}%` : '이슈 없음'
  // 진행 집계가 오기 전(p 없음)에는 담은 양 꼬리를 붙이지 않는다 — 「담은 양 0/40시간」이 깜빡이지 않게
  const suffix = capacityMetaSuffix(c.capacityMinutes, p)
  return `${range} · ${progress}${suffix}`
}

/**
 * 모바일 메타 글 끝에 붙는 담은 양(WP-2308) — 가용량이 있으면 「 · 담은 양 34/40시간」(넘치면 「 (6시간 넘침)」),
 * 가용량이 없고 담은 양만 있으면 「 · 담은 양 34시간」, 둘 다 없으면(또는 진행 집계가 아직 없으면) 빈 글자.
 * 넘침·분기 규칙은 capacitySummary 한 곳에서 오고, 여기서는 모바일용으로 「34/40시간」처럼 줄여 쓰기만 한다.
 * 정시가 아니면 「5시간 30분 / 40시간」처럼 단위를 모두 적는다.
 */
function capacityMetaSuffix(capacity: number | null, p: CycleProgress | undefined): string {
  const s = capacitySummary(capacity, p)
  if (!s || !p) return ''
  if (capacity === null) return ` · ${s.label}`
  const estimate = p.estimateMinutes
  const whole = estimate % 60 === 0 && capacity % 60 === 0
  const amount = whole ? `${estimate / 60}/${capacity / 60}시간` : `${formatMinutes(estimate)} / ${formatMinutes(capacity)}`
  const over = s.overflowText ? ` (${s.overflowText})` : ''
  return ` · 담은 양 ${amount}${over}`
}

/** 사이클 행의 담은 양 / 가용량 요약(WP-2308) — CycleCapacityBar 가 그대로 그린다. */
export interface CapacitySummary {
  /** 「담은 양 34시간 / 팀 가용량 40시간 (85%)」 또는 가용량이 없으면 「담은 양 34시간」. */
  label: string
  /** 담은 양 ÷ 가용량(넘치지 않으면 내림·넘치면 올림, 100 초과 가능). 가용량이 없으면 null — 0 나누기를 피한다. */
  percent: number | null
  /** 가용량을 넘겼을 때만 「6시간 넘침」. */
  overflowText: string | null
  /** 「쓴 12시간 · 남은 22시간」 — 쓴·담은 양이 모두 0 이면 null. */
  timeText: string | null
}

/**
 * 사이클 행 담은 양 요약(WP-2308). 가용량도 담은 양도 없으면 줄을 숨기도록 null.
 * percent 는 가용량이 있을 때만 계산해 「NaN%」·0 나누기가 나지 않게 한다.
 * 진행 집계가 아직 없으면(p undefined) null — 「담은 양 0분 / … (0%)」가 깜빡이지 않게 집계가 올 때까지 줄을 그리지 않는다.
 */
export function capacitySummary(
  capacity: number | null,
  p: Pick<CycleProgress, 'estimateMinutes' | 'spentMinutes' | 'remainingMinutes'> | undefined,
): CapacitySummary | null {
  if (!p) return null
  const { estimateMinutes: estimate, spentMinutes: spent, remainingMinutes: remaining } = p
  if (capacity === null && estimate === 0) return null
  const timeText = spent === 0 && estimate === 0 ? null : `쓴 ${formatMinutes(spent)} · 남은 ${formatMinutes(remaining)}`
  if (capacity === null) return { label: `담은 양 ${formatMinutes(estimate)}`, percent: null, overflowText: null, timeText }
  // 비율은 넘침 판정(분 단위)과 맞춘다 — 넘치지 않으면 내림, 넘치면 올림. 반올림이면 ±0.5% 안에서 「(100%)」와 「1분 넘침」이
  // 함께 보이거나, 「(100%)」인데 넘침이 없는 경우가 어긋나 보였다(리뷰 후속 #2092). capacity 는 위에서 null 이 아니고 양수(서버 검증).
  const over = estimate > capacity
  // 정수 나눗셈으로 — (estimate / capacity) * 100 은 부동소수 오차(29% → 28.999…)로 내림·올림이 1% 어긋난다.
  const scaled = estimate * 100
  const percent = over ? Math.ceil(scaled / capacity) : Math.floor(scaled / capacity)
  return {
    label: `담은 양 ${formatMinutes(estimate)} / 팀 가용량 ${formatMinutes(capacity)} (${percent}%)`,
    percent,
    overflowText: over ? `${formatMinutes(estimate - capacity)} 넘침` : null,
    timeText,
  }
}

/**
 * 시작일·종료일 중 하나라도 비었는가(WP-1316) — 사이클 기간은 필수라 비면 저장하지 못한다(서버도 400). 날짜 없이 만들어진 예전 사이클도
 * 수정할 때 기간을 채워야 저장된다.
 */
export function isCycleDateMissing(startDate: string, endDate: string): boolean {
  return !startDate || !endDate
}

/**
 * 종료일이 시작일보다 빠른가(#804). 둘 중 하나라도 비어 있으면 이 검사는 넘긴다 — 빈 날짜는 isCycleDateMissing 이 막는다.
 * 값은 yyyy-MM-dd(HTML date input) 라 문자열 비교가 곧 날짜 비교다.
 */
export function isCycleDateRangeInvalid(startDate: string, endDate: string): boolean {
  return Boolean(startDate && endDate && endDate < startDate)
}

/**
 * 이슈 사이클 피커에서 이 사이클을 고를 수 있는가(WP-659). 완료 사이클에는 새로 붙일 수 없다(서버 replace·move 와 같은 규칙) —
 * 다만 이미 붙어 있던 완료 사이클은 떼거나 다시 체크할 수 있게 둔다(완료 전에 배정된 기록).
 */
export function canPickCycle(c: Pick<CycleResponse, 'id' | 'status'>, attachedIds: ReadonlySet<number>): boolean {
  return c.status !== 'COMPLETED' || attachedIds.has(c.id)
}

/** 팀 가용량 칸 해석 결과 — 성공이면 분(빈 칸은 null=지움), 실패면 칸 아래에 보일 오류 문구. */
export type CapacityParse = { ok: true; minutes: number | null } | { ok: false; error: string }

/**
 * 팀 가용량 칸(시간) 해석(WP-2308) — 빈 칸은 가용량 없음(null). '40'·'37.5'·'37h 30m' 는 분으로 바꾼다.
 * 0 이하·읽을 수 없는 값·상한(9999시간) 초과는 오류로 돌려 저장을 막는다(서버도 같은 규칙으로 400).
 */
export function parseCapacityInput(text: string): CapacityParse {
  if (!text.trim()) return { ok: true, minutes: null }
  const minutes = parseDuration(text)
  if (minutes === null) return { ok: false, error: '팀 가용량은 40 이나 37h 30m 처럼 0보다 큰 시간으로 적어 주세요' }
  if (minutes > MAX_ESTIMATE_MINUTES) return { ok: false, error: '9999시간까지 적을 수 있어요' }
  return { ok: true, minutes }
}

/** 저장된 가용량(분)을 칸 글자로 — null 은 빈 칸, 정시는 '40', 아니면 '37h 30m'(parseCapacityInput 이 다시 읽을 수 있는 꼴). */
export function capacityInputText(minutes: number | null): string {
  if (minutes === null) return ''
  return minutes % 60 === 0 ? String(minutes / 60) : formatMinutesShort(minutes)
}
