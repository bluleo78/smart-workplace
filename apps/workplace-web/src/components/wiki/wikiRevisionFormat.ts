import { format, isSameDay, subDays } from 'date-fns'

import { formatDateMonthDay, parseUtcDate } from '@/lib/formatters'
import { groupConsecutive } from '@/lib/groupConsecutive'

import type { WikiRevisionItem, WikiRevisionPerson } from '../../types/wiki'

/**
 * 노트 버전 기록(WP-282) 목록·미리보기 바의 표시 문구 — 화면 없이 vitest 로 검증하는 순수 함수 모음.
 * 시각은 모두 브라우저 로컬 시간대 기준이다(목록을 보는 사람의 하루 경계로 묶는다). 서버 문자열은 parseUtcDate 로 읽는다.
 * 시각은 date-fns 'HH:mm'(00~23 zero-pad) — ko-KR Intl 의 hour12:false 는 엔진에 따라 자정을 "24:00" 으로 그릴 수 있어 쓰지 않는다.
 */

/** "HH:mm"(24시간). */
export function revisionTime(iso: string): string {
  return format(parseUtcDate(iso), 'HH:mm')
}

/** 날짜 묶음 머리 — 오늘·어제는 말로, 그 밖엔 "M월 D일"(연도는 붙이지 않는다 — 목록 상한 200개라 대개 올해 안). */
export function revisionDayLabel(iso: string, now: Date = new Date()): string {
  const d = parseUtcDate(iso)
  if (isSameDay(d, now)) return '오늘'
  if (isSameDay(d, subDays(now, 1))) return '어제'
  return formatDateMonthDay(iso)
}

/**
 * 판 이름 — 오늘 판은 "HH:mm 버전", 그 밖엔 날짜 묶음 말을 앞에 붙인다("어제 17:48 버전"·"10월 5일 09:12 버전").
 * 모바일 미리보기 제목·복원 토스트가 쓴다 — 시각만 보이면 어제·그제 판이 오늘 판처럼 읽힌다.
 */
export function revisionVersionLabel(iso: string, now: Date = new Date()): string {
  const day = revisionDayLabel(iso, now)
  const time = revisionTime(iso)
  return day === '오늘' ? `${time} 버전` : `${day} ${time} 버전`
}

/** 미리보기 바 문구 — "{M월 D일 HH:mm} 버전 미리보기 — 읽기 전용". */
export function revisionBarLabel(iso: string): string {
  return `${formatDateMonthDay(iso)} ${revisionTime(iso)} 버전 미리보기 — 읽기 전용`
}

/**
 * 편집자 이름을 사람 카드 트리거로 그릴 때의 나누기(WP-1768) — 1~2명은 모두, 3명 이상은 첫 사람만 + 나머지 수(more).
 * 편집자 표시 규칙의 단일 구현이며 revisionEditorsLabel 이 이것 위에 얹혀 글자·트리거 표시가 어긋나지 않는다.
 */
export function revisionEditorsShown(editors: WikiRevisionPerson[]): { shown: WikiRevisionPerson[]; more: number } {
  if (editors.length <= 2) return { shown: editors, more: 0 }
  return { shown: [editors[0]], more: editors.length - 1 }
}

/** 편집자 표시 — 1~2명은 ", " 로 잇고, 3명 이상은 "{첫 사람} 외 {n-1}명". 없으면 빈 문자열. */
export function revisionEditorsLabel(editors: WikiRevisionPerson[]): string {
  const { shown, more } = revisionEditorsShown(editors)
  return shown.map((e) => e.name).join(', ') + (more > 0 ? ` 외 ${more}명` : '')
}

/**
 * 목록 항목을 로컬 날짜로 묶는다 — 입력 순서(최신순)를 유지하고, 연달아 같은 날인 항목끼리 한 묶음이 된다.
 * at 은 항목의 편집 시각(ISO).
 */
export function groupRevisionsByDay<T>(entries: T[], at: (e: T) => string, now: Date = new Date()): { label: string; entries: T[] }[] {
  return groupConsecutive(entries, (e) => revisionDayLabel(at(e), now))
}

/** 이 행을 고르고 미리 보고 되돌릴 수 있는지(WP-3210) — 수정 잠금 켬/끔 기록 행은 본문 판이 아니라 false. 구버전 서버 응답(필드 없음)은 true. */
export function isRestorableRevision(item: Pick<WikiRevisionItem, 'restorable'>): boolean {
  return item.restorable !== false
}

/**
 * 목록 행의 React key(WP-3210) — 잠금 기록 행의 version 은 실제 판과 겹칠 수 있어 version 만으로는 유일하지 않다.
 * 사유·시각을 함께 묶는다.
 */
export function revisionRowKey(item: Pick<WikiRevisionItem, 'reason' | 'version' | 'createdAt'>): string {
  return `${item.reason ?? 'NONE'}-${item.version}-${item.createdAt}`
}

/** 잠금 기록 행 꼬리 문구 — 이름 뒤에 붙는다(「{이름} 님이 수정 잠금을 켬/끔」). */
export function editLockRevisionTail(item: Pick<WikiRevisionItem, 'reason'>): string {
  return item.reason === 'EDIT_LOCK' ? ' 님이 수정 잠금을 켬' : ' 님이 수정 잠금을 끔'
}

/** 잠금 기록 행 전체 문구 — 잠근 사람이 응답에 없으면(탈퇴 등) 「구성원」. 사람 카드 없이 글자만 필요한 곳(HTML 문서 대화상자)이 쓴다. */
export function editLockRevisionLabel(item: Pick<WikiRevisionItem, 'reason' | 'editors'>): string {
  return `${item.editors[0]?.name ?? '구성원'}${editLockRevisionTail(item)}`
}

