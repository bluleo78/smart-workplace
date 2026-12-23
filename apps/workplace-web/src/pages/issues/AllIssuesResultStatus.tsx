// WP-2486: 「모든 이슈」(/issues)의 필터·검색 결과 건수를 스크린리더에 알리는 화면 밖(sr-only) live region (WCAG 4.1.3).
// 프로젝트 이슈 탭의 IssueResultStatus(WP-1777)와 같은 규칙이되, 이 화면은 목록이 보고한 건수를 그대로 쓴다
// (전체 총계 API 가 프로젝트용이라 범위가 다르다). 그래서 건수가 더 있으면(hasMore) 「N건 이상」으로 읽는다.
// 다른 점: 같은 조건에서 건수가 달라져도 문구를 새 건수로 맞추지 않는다(IssueResultStatus 는 WP-3381 부터 소리 없이 맞춘다).
import { useEffect, useState } from 'react'

import { allIssuesFailureAnnouncement, allIssuesResultAnnouncement } from '@/lib/issueResultAnnouncement'

/**
 * 목록이 보고한 건수와, 그 보고가 나온 시점의 조건 키 — 키가 지금 조건과 같아야 「새 조건의 결과」다.
 * settled 는 그 건수가 자리채움·재조회 중이 아닌 확정된 결과라는 뜻(확정 전 건수를 읽으면 틀린 안내가 된다).
 */
export type AllIssuesReported = { key: string; count: number; hasMore: boolean; settled: boolean }

/**
 * 결과 건수 안내 영역. 화면에는 보이지 않는다.
 * - 처음 렌더의 조건은 안내하지 않는다(첫 진입에 불쑥 읽히지 않게). 조건이 한 번이라도 바뀐 뒤부터 안내한다.
 * - 조건이 바뀌면 문구를 먼저 비우고, 새 조건의 건수가 보고되면 한 틱 뒤 다시 채운다 — 같은 건수여도 낭독기가 변화를 알아채게 한다.
 * - 같은 조건에서 이미 알렸다면 재조회로 건수가 달라져도 다시 읽지 않는다(편집 중 불쑥 읽히는 것 방지).
 */
export function AllIssuesResultStatus({
  filterKey,
  reported,
  failed,
  failureSeq,
}: {
  filterKey: string
  reported: AllIssuesReported | null
  /** 목록(또는 필터 선택지) 조회가 실패했는가 — 켜지면 건수 대신 실패 문구를 알린다. */
  failed: boolean
  /** 실패 횟수 — 같은 키에서 실패가 또 일어나면(다시 시도 실패) 값이 커져 실패 문구를 비웠다 다시 채운다. */
  failureSeq: number
}) {
  // 알린 문구는 「지금 키」의 것만 둔다(키가 바뀌면 아래에서 비운다) — 같은 키의 재조회로는 다시 채우지 않는다.
  const [filled, setFilled] = useState<{ text: string; kind: 'failure' | 'count'; seq: number } | null>(null)
  // 렌더 중 상태 보정 패턴 — 조건 키가 처음 바뀐 순간부터 안내를 켜고 계속 켜 둔다.
  const [prevKey, setPrevKey] = useState(filterKey)
  const [changed, setChanged] = useState(false)
  if (prevKey !== filterKey) {
    setPrevKey(filterKey)
    setChanged(true)
    // 키가 바뀌면 기억한 문구를 버린다 — A→B→A 에서 옛 A 문구가 되살아나지 않고, A 의 결과가 확정된 뒤 다시 채운다.
    setFilled(null)
  }
  const text = filled?.text ?? ''
  // 지금 키에서 이미 알렸는가 — 실패 문구는 한 번만, 건수는 한 번 알린 뒤 다시 읽지 않는다. 단 실패 문구 뒤에 확정 결과가 오면(다시 시도) 건수가 실패 문구를 대체한다.
  const keyFilled = filled !== null
  const countFilled = filled?.kind === 'count'
  // 확정된(settled) 보고만 읽는다 — 자리채움·재조회 중 건수를 새 조건의 결과로 읽지 않게.
  // 첫 진입은 읽지 않지만, 실패를 알린 키라면 다시 시도의 결과는 조건이 바뀌지 않았어도 알린다.
  const ready = (changed || (keyFilled && !countFilled)) && reported?.key === filterKey && reported.settled
  const count = reported?.count
  const hasMore = reported?.hasMore ?? false

  const failureFilled = filled?.kind === 'failure'
  const filledSeq = filled?.seq
  const filledBlank = filled !== null && filled.text === ''

  useEffect(() => {
    // 실패는 조건이 바뀐 뒤든 아니든(첫 진입 포함) 알린다 — 조용히 빈 화면이 되지 않게.
    if (failed) {
      // 이미 건수를 알린 키에서는 실패를 덮지 않는다.
      if (countFilled) return
      // 처음이면 바로 채운다. 같은 키에서 실패가 또 일어났으면(failureSeq 증가) 문구를 먼저 비웠다가(다음 틱) 다시 채워 낭독기가 다시 읽게 한다.
      if (!keyFilled) {
        const timer = setTimeout(() => setFilled({ text: allIssuesFailureAnnouncement(), kind: 'failure', seq: failureSeq }), 0)
        return () => clearTimeout(timer)
      }
      if (failureFilled && filledSeq !== failureSeq) {
        const timer = setTimeout(() => setFilled({ text: '', kind: 'failure', seq: failureSeq }), 0)
        return () => clearTimeout(timer)
      }
      if (failureFilled && filledBlank) {
        const timer = setTimeout(() => setFilled({ text: allIssuesFailureAnnouncement(), kind: 'failure', seq: failureSeq }), 0)
        return () => clearTimeout(timer)
      }
      return
    }
    if (countFilled || !ready || count === undefined) return
    const timer = setTimeout(() => setFilled({ text: allIssuesResultAnnouncement(count, hasMore), kind: 'count', seq: failureSeq }), 0)
    return () => clearTimeout(timer)
  }, [ready, failed, failureSeq, keyFilled, countFilled, failureFilled, filledSeq, filledBlank, filterKey, count, hasMore])

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="all-issues-result-status">
      {text}
    </div>
  )
}
