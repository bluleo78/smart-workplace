/**
 * 문자열을 UTF-16 길이 max 이하로 자른다 — 서버(@Size)·입력칸(maxLength)·ai-agent(zod .max)가 모두 UTF-16 단위로 센다
 * (코드 포인트로 자르면 이모지 등이 섞여 상한을 넘어 400). 자른 끝이 서로게이트 쌍의 앞쪽이면 그 반쪽도 뺀다(깨진 글자를 남기지 않게).
 * 자모·ZWJ 로 이은 이모지 묶음은 코드 포인트 사이에서 잘릴 수 있다.
 */
export function clampUtf16(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}
