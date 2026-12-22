/**
 * 게시를 오래 막는 원인과 그 사유 한 줄(WP-3150) — 막힘 원인 하나가 사유 한 줄이 되게 한 곳에서만 적는다.
 * 게시 단추의 네이티브 `disabled` 와 툴팁 사유가 같은 함수를 보므로, 새 막힘 조건을 한쪽에만 더해도
 * 「버튼은 꺼지는데 사유가 없다」 가 재발하지 않는다(앱 CLAUDE.md 「권한·비활성 판정도 순수 함수로」).
 * 잠깐의 막힘(쓰기 진행 중·검사 중·변경 확인 중)은 여기에 넣지 않는다 — 사유가 깜빡이지 않게.
 *
 * `canManage: false` 분기는 게시 단추가 관리자에게만 그려져 화면에 못 나오지만,
 * disabled 판정과 동치를 유지하려고 같은 자리에 둔다.
 */
export function publishBlockReasonText(input: {
  canManage: boolean
  isLoggingOut: boolean
  conflict: boolean
  validationFailed: boolean
  errorCount: number
}): string | null {
  if (!input.canManage) return '워크플로우를 관리할 권한이 없습니다.'
  if (input.isLoggingOut) return '로그아웃 중이라 게시할 수 없습니다.'
  if (input.conflict) return '초안 충돌이 있어 게시할 수 없습니다 — 「최신 초안 불러오기」로 맞춰 주세요.'
  if (input.validationFailed) return '검사에 실패해 게시할 수 없습니다 — 검사 배지에서 다시 시도해 주세요.'
  if (input.errorCount > 0) return `검사 오류 ${input.errorCount}건이 있어 게시할 수 없습니다 — 오류를 먼저 고쳐 주세요.`
  return null
}