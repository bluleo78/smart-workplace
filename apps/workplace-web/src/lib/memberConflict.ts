import { extractApiErrorCode, isConflictError } from './api-error'

/**
 * 구성원 역할·활성 저장이 「다른 관리자가 먼저 바꿔서」 막힌 충돌(409 + errors.code=MEMBER_CONFLICT)인가 (WP-2919).
 * 같은 409 라도 다른 사유(코드 없음·다른 코드 — 마지막 관리자 가드 등)는 충돌이 아니므로 상태와 코드를 함께 본다.
 * 역할 저장·활성 전환이 같은 판정을 쓰도록 한 곳에 둔다.
 */
export function isMemberConflict(error: unknown): boolean {
  return isConflictError(error) && extractApiErrorCode(error) === 'MEMBER_CONFLICT'
}
