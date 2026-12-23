/**
 * 글을 max 자(UTF-16)에서 자르고 suffix 를 붙인다(WP-3250). 상한 안이면 그대로 준다.
 * 자른 자리가 이모지 같은 서로게이트 쌍 한가운데면 홀로 남은 앞쪽을 뗀다 — 깨진 글자가 든 프롬프트는 모델 API 가 거절할 수 있다.
 */
export function cutText(text: string, max: number, suffix: string): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}${suffix}`;
}
