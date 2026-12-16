import { priorityRank } from '@/lib/issueGrouping'
import type { IssueResponse } from '@/types/issue'

// 위젯 행의 출처 버킷 — 위급도 정렬 순서를 표현한다. ③④는 향후 백엔드 신호용 자리.
export type MyTaskBucket =
  | 'due'
  | 'blocked'
  | 'ai_followup'
  | 'mention'
  | 'in_progress'
  | 'todo'         // ⑤-b 미시작 배정(status=TODO, 마감·blocked 없음)
  | 'watched'

export interface MyTaskRow {
  issue: IssueResponse
  bucket: MyTaskBucket
}

export interface MyTaskResult {
  rows: MyTaskRow[]
  waitingCount: number
  isEmpty: boolean
  watchedTotal: number
  watchedToday: number
}

// 로컬 타임존 기준 YYYY-MM-DD 키.
function dateKeyLocal(d: Date): string {
  const y = d.getFullYear()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${day}`
}

// "오늘+1"(내일) 날짜 키 — 마감 임박 상한.
function tomorrowKey(now: Date): string {
  const t = new Date(now)
  t.setDate(t.getDate() + 1)
  return dateKeyLocal(t)
}

// 담당 버킷 내 정렬: priority desc → dueDate asc(null 뒤) → updatedAt desc.
function compareAssigned(a: IssueResponse, b: IssueResponse): number {
  // 우선순위 순위는 공용 priorityRank(매우 높음 먼저, WP-886) — 화면마다 따로 둔 순위표가 단계 추가 때 어긋나지 않게.
  const p = priorityRank(a.priority) - priorityRank(b.priority)
  if (p !== 0) return p
  const ad = a.dueDate ?? '￿'
  const bd = b.dueDate ?? '￿'
  if (ad !== bd) return ad < bd ? -1 : 1
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0
}

/**
 * 홈 "내 작업" 위젯 행 구성 — 담당/워치 이슈를 위급도 버킷으로 분류·정렬·중복제거한다.
 * - 담당기반(due/blocked/in_progress) 행이 주인공, 워치는 limit 까지 채움(담당 0 이면 행 없음).
 * - now 를 주입받아 마감/오늘 판정을 결정적으로 한다(테스트 용이).
 */
export function buildMyTaskRows(
  assigned: IssueResponse[],
  watched: IssueResponse[],
  limit: number,
  now: Date,
  // 「오늘 변동」(updatedAt 의 로컬 날짜) 판정 기준 시각 — 마감 분류는 서버 기준일(now)을 쓰더라도 updatedAt 은 브라우저 로컬 시각이라 실제 지금과 비교해야 어긋나지 않는다(WP-2564). 기본은 now.
  changedNow: Date = now,
): MyTaskResult {
  const dueLimit = tomorrowKey(now)
  const active = assigned.filter((i) => i.status !== 'DONE' && i.status !== 'CANCELED')

  const due = active
    .filter((i) => i.dueDate != null && i.dueDate <= dueLimit)
    .sort(compareAssigned)
  const dueIds = new Set(due.map((i) => i.id))

  const blocked = active
    .filter((i) => i.blocked && !dueIds.has(i.id))
    .sort(compareAssigned)
  const blockedIds = new Set(blocked.map((i) => i.id))

  const inProgress = active
    .filter((i) => i.status === 'IN_PROGRESS' && !dueIds.has(i.id) && !blockedIds.has(i.id))
    .sort(compareAssigned)

  // 미시작 배정 — status=TODO 이면서 due/blocked 에 안 잡힌 것. (in_progress 는 status 로 자연 배제)
  const todo = active
    .filter((i) => i.status === 'TODO' && !dueIds.has(i.id) && !blockedIds.has(i.id))
    .sort(compareAssigned)

  const assignedRows: MyTaskRow[] = [
    ...due.map((issue) => ({ issue, bucket: 'due' as const })),
    ...blocked.map((issue) => ({ issue, bucket: 'blocked' as const })),
    ...inProgress.map((issue) => ({ issue, bucket: 'in_progress' as const })),
    ...todo.map((issue) => ({ issue, bucket: 'todo' as const })),
  ]
  const waitingCount = assignedRows.length

  const changedKey = dateKeyLocal(changedNow)
  const watchedToday = watched.filter((i) => dateKeyLocal(new Date(i.updatedAt)) === changedKey).length

  if (waitingCount === 0) {
    return { rows: [], waitingCount: 0, isEmpty: true, watchedTotal: watched.length, watchedToday }
  }

  const usedIds = new Set(assignedRows.map((r) => r.issue.id))
  const watchedRows: MyTaskRow[] = [...watched]
    .filter((i) => !usedIds.has(i.id))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .map((issue) => ({ issue, bucket: 'watched' as const }))

  const rows = [...assignedRows, ...watchedRows].slice(0, limit)
  return { rows, waitingCount, isEmpty: false, watchedTotal: watched.length, watchedToday }
}

// YYYY-MM-DD 날짜까지 남은 일수 — now 의 로컬 자정 기준(음수=지남, 0=오늘).
// new Date('yyyy-MM-dd') 는 UTC 자정으로 파싱돼 KST 등에서 하루 어긋나므로 로컬 생성자로 만든다.
// 마감 라벨·사이클 남은 일수(D-N) 가 같은 규칙을 쓰도록 공용화했다.
export function daysUntilLocalDate(date: string, now: Date): number {
  const [y, m, d] = date.split('-').map(Number)
  const target = new Date(y, m - 1, d)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / 86_400_000)
}

// 마감 메타 텍스트 — 지남/오늘/D-n. dueDate 는 YYYY-MM-DD, now 기준 로컬 자정 일수 차.
export function dueLabel(dueDate: string, now: Date): string {
  const days = daysUntilLocalDate(dueDate, now)
  if (days < 0) return '지남'
  if (days === 0) return '오늘'
  return `D-${days}`
}

/**
 * 「n건이 나를 기다림」 수 결정(WP-2930) — 목록에 다음 페이지가 없으면 목록이 전부이므로 목록에서 센 수를 그대로 쓴다
 * (이슈를 닫은 직후 목록은 다시 받지만 오늘 요약은 최대 5분 늦게 갱신돼, 서버 총수를 쓰면 옛 수가 남는다 — 리뷰 지적).
 * 다음 페이지가 있으면(한 페이지 50건 포화) 서버가 센 담당 열린 이슈 총수를 쓰되, 조회 시점 차로 더 작으면 목록 수를 쓴다.
 * 서버 총수가 없으면(옛 서버·요약 조회 실패) 목록 길이를 쓰되, 다음 페이지가 있으면 more 로 알려 「50+」 처럼 보이게 한다(거짓 정확값 금지).
 */
export function resolveWaitingCount(
  listCount: number,
  listHasMore: boolean,
  serverTotal: number | undefined,
): { count: number; more: boolean } {
  if (!listHasMore) return { count: listCount, more: false }
  if (serverTotal !== undefined) return { count: Math.max(listCount, serverTotal), more: false }
  return { count: listCount, more: true }
}
