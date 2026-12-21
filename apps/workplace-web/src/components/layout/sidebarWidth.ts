// 앱 왼쪽 목록(2차 사이드바) 폭 — 범위·기본값과 앱별 localStorage 읽기/쓰기(WP-878).
// 컴포넌트 파일과 분리해 순수 로직만 둔다(react-refresh 규칙 + vitest 단위 테스트 대상).
import { clampWidth } from '@/lib/clampWidth'

/**
 * 기본 폭 — 사이드바들이 원래 쓰던 w-56(224px)과 같다. 저장값이 없으면 화면이 예전과 똑같다.
 * 각 사이드바 <aside> 의 w-56 은 래퍼(데스크톱 ResizableSidebar·모바일 sidebarListClass)가 덮으므로 실제 기본 폭은 여기서 정한다.
 */
export const SIDEBAR_DEFAULT_WIDTH = 224
// 캘린더 사이드바 기본 폭(WP-3142) — 미니 달력 날짜 칸 폭이 사이드바 폭/7 이라 (240-8)/7≈33px 로 최소 클릭 타겟 32px 를 넘긴다.
// 저장된 폭이 있으면 그 값이 우선이다.
export const CALENDAR_SIDEBAR_DEFAULT_WIDTH = 240
/** 최소 폭 — 아이콘 + 짧은 이름이 잘리지 않는 정도. */
export const SIDEBAR_MIN_WIDTH = 180
/** 최대 폭 — 본문을 지나치게 밀어내지 않는 상한. */
export const SIDEBAR_MAX_WIDTH = 480

/** 프로젝트 화면 에픽 패널(WP-1343)의 폭 키 — 고정 패널 틀과 드래그 중 떠 있는 패널이 같은 값을 쓴다. 모든 프로젝트 공통. */
export const EPIC_PANEL_WIDTH_KEY = 'epic-panel'

/** 앱마다 따로 기억한다(노트는 넓게, 설정은 좁게) — 키 예: sidebar-width:wiki */
const sidebarWidthKey = (widthKey: string) => `sidebar-width:${widthKey}`

/** 앱 영역(레일·AI 패널을 뺀 폭) 중 목록이 차지할 수 있는 비율 — 좁은 창·AI 패널을 연 화면에서 본문 자리를 남긴다. */
export const SIDEBAR_MAX_RATIO = 0.4

/** 앱 영역 폭(containerWidth)에서 목록이 쓸 수 있는 상한 — SIDEBAR_MAX_WIDTH 와 비율 상한 중 작은 쪽. */
export function sidebarMaxFor(containerWidth: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.floor(containerWidth * SIDEBAR_MAX_RATIO))
}

/**
 * 저장된 폭을 읽는다. 없거나 숫자가 아니거나 저장소 접근이 막혔으면(사생활 보호 모드 등) 기본 폭.
 * fallback(WP-3142): 앱별 기본 폭 — 캘린더처럼 미니 달력 칸 폭을 32px 이상으로 맞추려 240 을 쓰는 화면용. 생략하면 SIDEBAR_DEFAULT_WIDTH.
 */
export function readSidebarWidth(widthKey: string, fallback: number = SIDEBAR_DEFAULT_WIDTH): number {
  try {
    const raw = localStorage.getItem(sidebarWidthKey(widthKey))
    if (raw === null) return fallback
    const n = Number(raw)
    return Number.isFinite(n) ? clampWidth(n, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH) : fallback
  } catch {
    return fallback
  }
}

/** 폭을 저장한다. 기본 폭(앱별 기본 폭 defaultWidth, WP-3142)이면 키를 지워 「손대지 않음」 상태로 돌린다. 저장 실패는 조용히 무시(폭은 이번 화면에서만 유지). */
export function writeSidebarWidth(widthKey: string, width: number, defaultWidth: number = SIDEBAR_DEFAULT_WIDTH): void {
  try {
    if (width === defaultWidth) localStorage.removeItem(sidebarWidthKey(widthKey))
    else localStorage.setItem(sidebarWidthKey(widthKey), String(width))
  } catch {
    // 저장소가 막힌 환경 — 무시
  }
}

/** 접힌 보조 패널의 폭(px) — 가장자리에 얇은 띠만 남겨 다시 펼칠 손잡이로 쓴다. */
export const SIDEBAR_COLLAPSED_WIDTH = 12

/** 앱마다 따로 기억한다 — 키 예: sidebar-collapsed:wiki */
const sidebarCollapsedKey = (widthKey: string) => `sidebar-collapsed:${widthKey}`

/** 접힘 여부를 읽는다. 저장값이 없거나 저장소 접근이 막혔으면 펼침(false). */
export function readSidebarCollapsed(widthKey: string): boolean {
  try {
    return localStorage.getItem(sidebarCollapsedKey(widthKey)) === '1'
  } catch {
    return false
  }
}

/** 접힘을 저장한다. 펼침이면 키를 지워 「손대지 않음」 상태로 돌린다. 저장 실패는 조용히 무시(이번 화면에서만 유지). */
export function writeSidebarCollapsed(widthKey: string, collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(sidebarCollapsedKey(widthKey), '1')
    else localStorage.removeItem(sidebarCollapsedKey(widthKey))
  } catch {
    // 저장소가 막힌 환경 — 무시
  }
}
