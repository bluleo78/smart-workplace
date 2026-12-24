// 게시글 작성자·작성일(WP-3446) — 작성일 칸은 브라우저 시간대와 무관하게 KST 로 보이고 보낸다.
import { INCOMPLETE_DATE_MESSAGE } from './dateInput'
import { kstParts, pad2, parseUtcDate } from './formatters'

/** 작성일의 아래 한계(KST 칸 값) — 연도를 잘못 넣은 값(24 → 0024 년)을 막는다. 서버와 같다. */
const MIN_CREATED_AT = '1970-01-01T00:00'

/** 저장된 시각 → datetime-local 칸 값(KST, 분까지). */
export function toKstInput(iso: string): string {
  const { y, m, d, h, min } = kstParts(parseUtcDate(iso))
  return `${y}-${pad2(m)}-${pad2(d)}T${pad2(h)}:${pad2(min)}`
}

/** datetime-local 칸 값 → 서버로 보내는 KST 시각. */
export function fromKstInput(value: string): string {
  return `${value}:00+09:00`
}

/**
 * 작성일 칸의 오류 문구, 없으면 null. base 는 폼을 연 때의 칸 값(새 글은 '')이고, incomplete 는 덜 넣은 상태(validity.badInput)다.
 * 수정에서는 작성일을 비울 수 없어 새 글과 안내가 다르다.
 */
export function createdAtError(value: string, base: string, now: Date, incomplete: boolean): string | null {
  if (incomplete) return base === '' ? INCOMPLETE_DATE_MESSAGE : '작성일을 끝까지 입력해 주세요'
  if (value === base) return null
  if (!value) return '작성일을 입력해 주세요'
  // 칸 값은 연도 네 자리(0024)로 와 글자 순서가 시간 순서다.
  if (value < MIN_CREATED_AT) return '작성일은 1970년 1월 1일 이후여야 합니다'
  return new Date(fromKstInput(value)) > now ? '작성일은 지금보다 앞이어야 합니다' : null
}
