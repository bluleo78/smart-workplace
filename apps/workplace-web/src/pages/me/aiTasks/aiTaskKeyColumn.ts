// AI 위임 작업 표의 ID 열 폭(WP-3679) — table-fixed 표는 칸 내용에 맞춰 넓어지지 않아, 고정 72px 이면 긴 이슈 키가 두 줄로 꺾이고 제목 칸을 덮는다.
import { formatIssueKey } from '@/lib/issueKey'
import type { IssueResponse } from '@/types/issue'

/** 키가 짧을 때의 ID 열 폭(rem, 72px). */
export const KEY_COL_MIN_REM = 4.5

/** 키 글자(text-xs 고정폭 12px) 하나의 폭 어림 — 넓은 편인 SF Mono(0.618em = 0.4635rem)를 덮는다.
 *  16자 키일 때 표 최소 폭이 1024 기본 배치의 표 폭(712px = 44.5rem)을 넘지 않는 값이기도 하다. */
const KEY_CHAR_REM = 0.465

/** 키와 제목 칸 사이 간격(rem). */
const KEY_GAP_REM = 0.5

/** 불러온 행의 가장 긴 이슈 키가 한 줄에 들어가는 ID 열 폭(rem) — 빈 목록·짧은 키는 기본 폭. */
export function keyColumnRem(items: Pick<IssueResponse, 'projectKey' | 'number'>[]): number {
  const longest = items.reduce((max, it) => Math.max(max, formatIssueKey(it.projectKey, it.number).length), 0)
  return Math.max(KEY_COL_MIN_REM, longest * KEY_CHAR_REM + KEY_GAP_REM)
}
