// 메시지 행 껍데기(WP-3282)의 접힘 상태 계산 — 화면에서 먼 행은 안쪽을 그리지 않고 높이만 차지하게 한다.
// 이 파일은 DOM 을 모르는 순수 함수(와 창의 알림 이름·브라우저 지원 판정)만 둔다. 언제 접고 펼칠지(IntersectionObserver·프레임 나누기)는 훅이 맡는다.
// 바뀐 것이 없으면 받은 객체를 그대로 돌려줘 불필요한 다시 그리기를 막는다.
import { PROGRESSIVE_INITIAL_ROWS } from '@/hooks/useProgressiveRows'

/** 잰 높이가 아직 없을 때 접힌 행의 추정 높이(px). */
export const COLLAPSED_ROW_ESTIMATE_PX = 44
/** 한 프레임에 접거나 펼치는 행 수. */
export const ROW_CHUNK = 8
/** 먼 행으로 가거나 처음 열 때 대상 앞뒤로 펼치는 행 수. */
export const REVEAL_RADIUS = 15

/**
 * 창이 행을 접은 커밋 직후 그 행에 보내는 알림(bubbles) — 행 안 컨트롤을 기억한 초점 복구 훅이 바로 잊는다. 안 그러면 다시 펼쳐진 뒤의
 * 새 메시지·반응이 「컨트롤이 사라졌다」로 읽혀 옛 행으로 초점을 끌어온다.
 */
export const MESSAGE_ROW_COLLAPSE_EVENT = 'message-row-collapse'

/**
 * 열린 칸을 닫으면 초점이 돌아갈 단추가 있는 행의 표식 — 창이 그 행을 접지 않는다. 앞·뒤로 가기로 다른 스레드로 바뀌어도 남아야 해서
 * 지금 열린 스레드의 원글(data-keep-mounted)과 따로 둔다. 초점을 돌려줄 쪽(useOpenThread)이 DOM 에 직접 달고 뗀다.
 */
export const FOCUS_RETURN_ATTR = 'data-focus-return'

/**
 * 접혀 있을 수 있는 행으로 가기 전에 그 행(또는 목록 안 요소)에 보내는 이벤트 — bubbles·cancelable 이어야 한다.
 * 창이 켜진 목록이면 preventDefault 하고 주변을 펼친 뒤 onReady 를 부른다. 아무도 막지 않으면 보낸 쪽이 바로 이어 간다.
 */
export const MESSAGE_ROW_REVEAL_EVENT = 'message-row-reveal'
export interface MessageRowRevealDetail {
  messageId: number
  onReady: () => void
}

/**
 * 창을 켤 수 있는 브라우저인가 — 스크롤 앵커링(overflow-anchor)이 없는 Safari·iOS 는 행이 펼쳐질 때마다 scrollTop 을 직접 고쳐야
 * 하는데, 관성 스크롤 중의 쓰기는 스크롤을 멎게 할 수 있고 실기기로 확인하지 못해 끈다. CSS.supports 가 없는 환경(jsdom)은 지원으로 본다.
 */
export function supportsScrollAnchoring(): boolean {
  return typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || CSS.supports('overflow-anchor', 'auto')
}

export interface MessageRowWindow {
  /**
   * 켜져 있으면 지금까지 본 가장 오래된 확정 메시지 id — 이보다 오래된 행이 새로 받은 앞 페이지다.
   * 꺼져 있는 동안은 지금 목록의 가장 오래된 id(대화를 바꾸면 화면이 key 로 다시 마운트돼 처음부터다).
   */
  firstId: number | null
  /** 접힌 메시지 id → 높이(px). */
  collapsed: ReadonlyMap<number, number>
  /** 접으며 잰 높이의 합·개수 — 아직 그린 적 없는 행의 높이를 평균으로 추정한다. */
  measuredSum: number
  measuredCount: number
}

export const EMPTY_MESSAGE_ROW_WINDOW: MessageRowWindow = {
  firstId: null,
  collapsed: new Map(),
  measuredSum: 0,
  measuredCount: 0,
}

/** ids 에서 id 와 그 앞뒤 radius 행. id 가 없으면 빈 배열. */
export function rowsAround(ids: readonly number[], id: number, radius: number): number[] {
  const index = ids.indexOf(id)
  return index < 0 ? [] : ids.slice(Math.max(0, index - radius), index + radius + 1)
}

/**
 * 메시지 목록(ids 는 오래된→최신 순)이 바뀔 때 접힘 상태를 맞춘다.
 * - 꺼져 있으면(active 거짓) 모두 펼친다.
 * - 켜진 채 처음 보는 목록이면 처음 그리는 쪽(fromStart 면 앞, 아니면 끝) PROGRESSIVE_INITIAL_ROWS 행만 펼치고 나머지를 접는다.
 * - 그 뒤에는 새로 받은 앞 페이지(가장 오래된 id 보다 오래된 행)만 접힌 채 시작한다. 새 메시지·낙관 id(음수)는 펼친 채다.
 * around 의 행마다 그 주변(±REVEAL_RADIUS)은 새로 접지 않는다(미읽음 구분선·링크 대상).
 */
export function syncMessageRowWindow(
  s: MessageRowWindow,
  ids: readonly number[],
  { active, fromStart, around }: { active: boolean; fromStart: boolean; around: readonly number[] },
): MessageRowWindow {
  const oldest = ids.find((id) => id > 0)
  if (!active) {
    const firstId = oldest ?? s.firstId
    return firstId === s.firstId && s.collapsed.size === 0 ? s : { ...s, firstId, collapsed: new Map() }
  }
  if (oldest === undefined) return s

  const previousFirst = s.firstId
  let candidates: readonly number[]
  if (previousFirst === null) candidates = fromStart ? ids.slice(PROGRESSIVE_INITIAL_ROWS) : ids.slice(0, -PROGRESSIVE_INITIAL_ROWS)
  else if (oldest < previousFirst) candidates = ids.filter((id) => id < previousFirst)
  else return s

  const revealed = new Set(around.flatMap((id) => rowsAround(ids, id, REVEAL_RADIUS)))
  const estimate = s.measuredCount > 0 ? s.measuredSum / s.measuredCount : COLLAPSED_ROW_ESTIMATE_PX
  const collapsed = new Map(s.collapsed)
  for (const id of candidates) {
    if (id > 0 && !revealed.has(id)) collapsed.set(id, estimate)
  }
  return { ...s, firstId: oldest, collapsed }
}

/** 잰 높이로 행을 접는다. 이미 접힌 행과 낙관 id(음수)는 건너뛴다. */
export function collapseRows(s: MessageRowWindow, heights: ReadonlyMap<number, number>): MessageRowWindow {
  const added = [...heights].filter(([id]) => id > 0 && !s.collapsed.has(id))
  if (added.length === 0) return s
  return {
    ...s,
    collapsed: new Map([...s.collapsed, ...added]),
    measuredSum: added.reduce((sum, [, height]) => sum + height, s.measuredSum),
    measuredCount: s.measuredCount + added.length,
  }
}

/** 접힌 행을 펼친다. */
export function expandRows(s: MessageRowWindow, ids: Iterable<number>): MessageRowWindow {
  const opened = [...ids].filter((id) => s.collapsed.has(id))
  if (opened.length === 0) return s
  const collapsed = new Map(s.collapsed)
  for (const id of opened) collapsed.delete(id)
  return { ...s, collapsed }
}
