/**
 * 쉼표로 나눈 값 목록을 허용 목록에 맞춰 정규화한다 — trim·대문자화·중복 제거. 빈 문자열은 통과(필터 없음).
 * 허용 밖 값이 있으면 그 값들(대문자화한 것)을 모아 돌려준다. 서버가 400 으로 거절할 값을 적용 전에 막으려는 검사(WP-3126).
 */
export function normalizeAllowedCsv(
  raw: string,
  allowed: readonly string[],
): { ok: true; value: string } | { ok: false; bad: string[] } {
  const tokens = [...new Set(raw.split(',').map((t) => t.trim().toUpperCase()).filter((t) => t !== ''))]
  const bad = tokens.filter((t) => !allowed.includes(t))
  return bad.length > 0 ? { ok: false, bad } : { ok: true, value: tokens.join(',') }
}
