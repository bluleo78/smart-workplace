import { CONTACT_NOTES_MAX } from '@/lib/validations/contact'

/**
 * 외부 연락처 메모를 화면에 보일 모양으로 다듬는다(WP-2223).
 * - 앞쪽 빈 줄과 끝 공백·빈 줄만 걷어 낸다 — trim() 과 달리 첫 줄의 들여쓰기는 남긴다.
 * - collapseBlankLines 면 연속 빈 줄을 빈 줄 하나로 줄인다(줄 수가 제한된 위젯에서 빈 줄이 줄을 먹지 않게).
 * - 상한(CONTACT_NOTES_MAX)을 넘으면 자르고, 자른 끝의 줄바꿈을 걷어 '…' 가 혼자 새 줄에 놓이지 않게 한다.
 * 「빈 줄」은 공백(전각 공백 등 포함)만 있는 줄이다. 보일 글자가 없으면(없음·공백뿐) null.
 */
export function formatContactNotes(
  notes: string | null | undefined,
  options: { collapseBlankLines?: boolean } = {},
): string | null {
  if (!notes || !/\S/.test(notes)) return null
  // \s* 가 마지막 줄바꿈까지 되물러 맞으므로 첫 글자 줄의 들여쓰기는 남는다
  let text = notes.replace(/^\s*\n/, '').trimEnd()
  // [^\S\n] = 줄바꿈을 뺀 공백
  if (options.collapseBlankLines) text = text.replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n')
  if (text.length <= CONTACT_NOTES_MAX) return text
  // 서로게이트 쌍(이모지 등)이 반으로 갈리면 한 칸 덜 자른다
  let end = CONTACT_NOTES_MAX
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return `${text.slice(0, end).trimEnd()}…`
}
