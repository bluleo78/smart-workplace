// 글쓰기의 필독·상단 고정 값(WP-3167) — 한 칸은 끝 날짜 하나다. null 은 끔, '' 은 켰지만 날짜를 비운 것.
import { addDays } from '@/lib/closedRange'
import type { BoardPostNotice } from '@/types/board'

export type NoticeKey = keyof BoardPostNotice

/** 화면의 두 칸 — 체크 이름과 끝 날짜 칸 이름. */
export const NOTICE_FIELDS: { key: NoticeKey; label: string }[] = [
  { key: 'mustReadUntil', label: '필독' },
  { key: 'pinnedUntil', label: '상단 고정' },
]

export const NO_NOTICE: BoardPostNotice = { mustReadUntil: null, pinnedUntil: null }

/** 켤 때의 기본 끝 날짜 — 오늘(KST) + 7일. */
export function defaultUntil(today: string): string {
  return addDays(today, 7)
}

/** 게시판이 켠 칸만 화면 값을 쓴다 — 끈 칸은 저장한 값 그대로라 보내도 지워지지 않는다. */
export function effectiveNotice(
  form: BoardPostNotice,
  base: BoardPostNotice,
  enabled: Record<NoticeKey, boolean>,
): BoardPostNotice {
  return {
    mustReadUntil: enabled.mustReadUntil ? form.mustReadUntil : base.mustReadUntil,
    pinnedUntil: enabled.pinnedUntil ? form.pinnedUntil : base.pinnedUntil,
  }
}

export const sameNotice = (a: BoardPostNotice, b: BoardPostNotice) =>
  a.mustReadUntil === b.mustReadUntil && a.pinnedUntil === b.pinnedUntil

/** 한 칸의 오류 — incomplete 는 날짜를 덜 넣은 상태. 지난 날짜는 바꿨을 때만 막는다(서버와 같은 규칙). */
export function noticeError(value: string | null, base: string | null, today: string, incomplete: boolean): string | null {
  if (incomplete) return '끝 날짜를 끝까지 입력해 주세요'
  if (value === null || value === base) return null
  if (value === '') return '끝 날짜를 입력해 주세요'
  return value < today ? '오늘 이후 날짜를 골라 주세요' : null
}
