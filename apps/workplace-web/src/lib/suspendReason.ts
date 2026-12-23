// 워크플로우 멈춘 까닭(WP-2246·WP-2362) — 타입·말머리·문구 변환. 의존성이 없는 순수 모듈이다.
// 왜 따로: lib/agentWork.ts 와 types/issue.ts 가 이것만 쓰려고 lib/workflow.ts(react-query·api client 를 끌어오는 훅 모듈)를 런타임 import 하지 않게 한다.
// lib/workflow.ts 가 이 이름들을 다시 내보내므로 기존 import 는 그대로 동작한다.

/** 멈춘 까닭 — rule 은 어떤 감시·실패가 멈췄는지, message 는 사람에게 보일 설명(없을 수 있다). */
export interface SuspendReason {
  rule: 'UNRESPONSIVE' | 'BLOCKED' | 'FAILED' | 'VISIT_LIMIT'
  message: string | null
  /** 반응 없음 멈춤의 세부 까닭(WP-3035) — OFFLINE(오프라인 2시간)·PICKUP·SILENCE 등. 옛 서버 응답·반응 없음이 아닌 멈춤은 없음/null. */
  cause?: string | null
}

/** 담당 AI 반응 없음으로 멈췄을 때 까닭 앞에 붙이는 말머리(까닭 줄·이동 기록 줄 공통). */
export const UNRESPONSIVE_LABEL = '담당 AI 반응 없음'

/** 담당 AI 가 오프라인이라 멈췄을 때의 말머리(WP-3035) — cause 가 OFFLINE 인 반응 없음 멈춤. */
export const OFFLINE_LABEL = '담당 AI 오프라인'

/** 이 단계를 맡은 담당이 한 명도 없어 멈췄을 때의 말머리(WP-3243) — cause 가 UNASSIGNED 인 반응 없음 멈춤. */
export const UNASSIGNED_LABEL = '담당 없음'

/** 반응 없음 멈춤의 cause(또는 알림 agentWorkState)가 UNASSIGNED 인지 — 배너 단추·조치 창·문구가 같은 판정을 쓴다. */
export function isUnassignedCause(cause: string | null | undefined): boolean {
  return cause === 'UNASSIGNED'
}

/** 반응 없음 멈춤의 cause(또는 이벤트 payload rule)가 OFFLINE 인지 — 이 판정을 화면 곳곳이 같이 쓴다. */
export function isOfflineCause(cause: string | null | undefined): boolean {
  return cause === 'OFFLINE'
}

/** 반응 없음 멈춤의 말머리 — UNASSIGNED 면 「담당 없음」, OFFLINE 이면 「담당 AI 오프라인」, 그 밖(PICKUP·SILENCE·없음)은 「담당 AI 반응 없음」. */
export function unresponsiveLabel(cause: string | null | undefined): string {
  if (isUnassignedCause(cause)) return UNASSIGNED_LABEL
  return isOfflineCause(cause) ? OFFLINE_LABEL : UNRESPONSIVE_LABEL
}

/**
 * 멈춘 까닭 줄 문구(WP-2246) — UNRESPONSIVE 면 「담당 AI 반응 없음 — {message}」(cause 가 OFFLINE 이면 「담당 AI 오프라인 — {message}」, WP-3035), 그 밖은 message 그대로.
 * message 가 비면 줄을 그리지 않도록 null 을 돌려준다.
 */
export function suspendReasonText(reason: SuspendReason | null | undefined): string | null {
  if (!reason?.message) return null
  return reason.rule === 'UNRESPONSIVE' ? `${unresponsiveLabel(reason.cause)} — ${reason.message}` : reason.message
}
