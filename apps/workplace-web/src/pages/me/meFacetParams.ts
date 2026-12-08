// URL SearchParams → useMeIssues 에 합칠 facet query 파라미터(status/priority CSV).
// 컴포넌트와 분리(react-refresh) — 횡단 "내 작업"/"AI 위임" 페이지가 공유.
import { formatClosedSpan, resolveClosedRange } from '../../lib/closedRange'
import { parseFilters } from '../../lib/issueFilters'

// yyyy-MM-dd(로컬) — dueDate=today(북마크용 상대 표현)를 푸는 기준. 홈 요약 「오늘 마감」 링크는 서버(워크스페이스) 오늘을
// dueFrom=dueTo 로 직접 실어 보내므로(WP-2564) 이 로컬 해석을 거치지 않는다.
function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// 마감 범위(WP-2555) — 딥링크의 dueFrom/dueTo 와 dueDate=today(로컬 오늘) 를 한 규칙으로 푼 {from,to}. 둘 다 없으면 null.
// 서버 조회(meFacetParams)와 필터 바 「마감」 칩(MeTaskFilterBar)이 같은 함수를 써서 칩에 보이는 범위와 실제 조회가 어긋나지 않게 한다.
// dueDate=today 는 직접 준 dueFrom/dueTo 보다 우선한다(홈 '오늘 마감' 딥링크는 오늘만, #275).
export function dueRangeFromParams(
  params: URLSearchParams,
  now: Date = new Date(),
): { from: string | null; to: string | null } | null {
  if (params.get('dueDate') === 'today') {
    const today = localDateKey(now)
    return { from: today, to: today }
  }
  const f = parseFilters(params)
  if (!f.dueFrom && !f.dueTo) return null
  return { from: f.dueFrom ?? null, to: f.dueTo ?? null }
}

// 「마감」 칩 문구 — 양끝이 있으면 구간(formatClosedSpan), 한쪽뿐이면 「M/D 까지」·「M/D 부터」.
export function dueRangeLabel(range: { from: string | null; to: string | null }, now: Date = new Date()): string {
  const { from, to } = range
  if (from && to) return formatClosedSpan(from, to, now)
  if (to) return `${formatClosedSpan(to, to, now)} 까지`
  if (from) return `${formatClosedSpan(from, from, now)} 부터`
  return ''
}

// parseFilters 로 읽어 알려진 enum 토큰만 통과(잘못된 URL 입력 방어). 비어 있으면 키 생략.
export function meFacetParams(params: URLSearchParams): Record<string, string> {
  const f = parseFilters(params)
  const out: Record<string, string> = {}
  if (f.statuses.length) out.status = f.statuses.join(',')
  if (f.priorities.length) out.priority = f.priorities.join(',')
  // 마감 범위 — 내 작업 위젯 '마감 임박' 그룹 딥링크(?dueTo=오늘+1)의 dueFrom/dueTo 직통과와,
  // 홈 '오늘 마감' 셀 딥링크(#275)의 dueDate=today(오늘 날짜 범위로 변환, URL 은 ?dueDate=today 로 안정 유지 — 북마크 가능).
  // 두 가지를 dueRangeFromParams 한 곳에서 풀어 필터 바 칩과 같은 범위로 서버 DUE_DATE 필터에 합친다.
  const due = dueRangeFromParams(params)
  if (due?.from) out.dueFrom = due.from
  if (due?.to) out.dueTo = due.to
  // 막힘(blocked) 필터 — 내 작업 위젯 '막힘' 그룹 딥링크(?blocked=true). 백엔드 /me/issues 가 이미 지원.
  if (f.blocked) out.blocked = 'true'
  // 완료일 기간(closedIn) — 개요 탭 「완료한 이슈」 카드·추이 막대가 고른 기간에 완료한 이슈를 할당 탭에서 보이게 건다(WP-1484).
  // 서버는 /me/issues 에서도 closedFrom/closedTo(KST 날짜 양끝 포함)를 받는다. 프리셋이면 지금 시점으로 푼다.
  if (f.closedIn) {
    const range = resolveClosedRange(f.closedIn)
    if (range) {
      out.closedFrom = range.from
      out.closedTo = range.to
    }
  }
  return out
}
