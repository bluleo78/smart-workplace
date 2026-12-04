// 워크플로우 멈춘 까닭(WP-2246·WP-2362) — 타입·말머리·문구 변환. 의존성이 없는 순수 모듈이다.
// 왜 따로: lib/agentWork.ts 와 types/issue.ts 가 이것만 쓰려고 lib/workflow.ts(react-query·api client 를 끌어오는 훅 모듈)를 런타임 import 하지 않게 한다.
// lib/workflow.ts 가 이 이름들을 다시 내보내므로 기존 import 는 그대로 동작한다.

/** 멈춘 까닭 — rule 은 어떤 감시·실패가 멈췄는지, message 는 사람에게 보일 설명(없을 수 있다). */
export interface SuspendReason {
  rule: 'UNRESPONSIVE' | 'BLOCKED' | 'FAILED' | 'VISIT_LIMIT'
  message: string | null
}

/** 담당 AI 반응 없음으로 멈췄을 때 까닭 앞에 붙이는 말머리(까닭 줄·이동 기록 줄 공통). */
export const UNRESPONSIVE_LABEL = '담당 AI 반응 없음'

/**
 * 멈춘 까닭 줄 문구(WP-2246) — UNRESPONSIVE 면 「담당 AI 반응 없음 — {message}」, 그 밖은 message 그대로.
 * message 가 비면 줄을 그리지 않도록 null 을 돌려준다.
 */
export function suspendReasonText(reason: SuspendReason | null | undefined): string | null {
  if (!reason?.message) return null
  return reason.rule === 'UNRESPONSIVE' ? `${UNRESPONSIVE_LABEL} — ${reason.message}` : reason.message
}
