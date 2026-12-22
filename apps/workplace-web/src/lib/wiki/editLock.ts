// 노트 수정 잠금(WP-3210) 순수 함수·상수 — 화면(머리 칩·메뉴·띠)과 에디터가 같은 판정·문구를 쓰게 모은다.
import type { WikiPageDetail } from '../../types/wiki'
import { formatDateShort } from '../formatters'

/** 서버가 잠긴 페이지의 쓰기를 거절할 때 돌려주는 errors.code(HTTP 409). */
export const PAGE_EDIT_LOCKED_CODE = 'PAGE_EDIT_LOCKED'

/** 잠겨서 막힌 동작의 비활성 이유 문구(전체 폭·AI 작성 등). */
export const EDIT_LOCKED_REASON = '잠긴 페이지'

/** 잠금한 사람 이름이 응답에 없을 때(탈퇴 등) 쓰는 대체 표기. */
const UNKNOWN_LOCKER = '구성원'

/** 페이지가 수정 잠금 상태인지 — editLockedBy 가 있으면 잠김. 구버전 서버 응답(필드 없음)은 안 잠김. */
export function isEditLocked(page: Pick<WikiPageDetail, 'editLockedBy'> | null | undefined): boolean {
  return page?.editLockedBy != null
}

/** 잠금 띠 문구 — 「수정 잠금 — 읽기만 할 수 있습니다 · {이름} 님이 {날짜}에 잠금」. */
// 잠근 시각이 응답에 없으면(구버전·누락) 「undefined/Invalid Date」가 보이지 않게 날짜 부분을 뺀다.
export function editLockBannerText(name: string | null | undefined, lockedAt: string | null | undefined): string {
  const when = lockedAt ? `${formatDateShort(lockedAt)}에 ` : ''
  return `수정 잠금 — 읽기만 할 수 있습니다 · ${name || UNKNOWN_LOCKER} 님이 ${when}잠금`
}
