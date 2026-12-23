// WP-1943: 결과 문구를 스크린리더에 알리는 화면 밖(sr-only) live region — IssueResultStatus 의 범용판.
// 다른 점: 같은 조건에서 문구가 달라져도 새 문구로 맞추지 않는다(IssueResultStatus 는 WP-3381 부터 소리 없이 맞춘다).
import { useEffect, useState } from 'react'

/**
 * 결과 안내 영역. 화면에는 보이지 않는다.
 * - 첫 렌더의 conditionKey 는 읽지 않는다(announceInitial 이면 읽는다). 키가 한 번이라도 바뀐 뒤부터 안내한다
 *   (연락처 목록↔그룹 전환도 키가 달라져 이 규칙으로 안내가 이어진다 — 영역은 늘 하나만 마운트돼 있으므로).
 * - 키가 바뀌면 문구를 먼저 비우고, ready 이면서 text 가 있을 때 한 틱 뒤 채운다 — 같은 문구도 다시 낭독되게 한다.
 * - 같은 키에서 이미 알렸다면 text 가 달라져도 다시 채우지 않는다(조작 중 불쑥 읽히는 것 방지).
 */
export function ResultStatus({
  conditionKey,
  ready,
  text,
  testId,
  announceInitial = false,
}: {
  conditionKey: string
  ready: boolean
  text: string
  testId: string
  /** 첫 렌더의 결과도 알린다 — 검색어가 든 채로 열리는 팝업처럼, 열린 순간의 결과가 사용자의 조작 결과일 때(WP-3295). */
  announceInitial?: boolean
}) {
  // 렌더 중 상태 보정 패턴 — 키가 처음 바뀐 순간부터 안내를 켠다(한 번 켜면 유지).
  // filled = 이번 키에서 이미 알린 문구. 키가 바뀌면 비우므로 키를 따로 저장하지 않는다.
  const [filled, setFilled] = useState<string | null>(null)
  const [prevKey, setPrevKey] = useState(conditionKey)
  const [changed, setChanged] = useState(announceInitial)
  if (prevKey !== conditionKey) {
    setPrevKey(conditionKey)
    setChanged(true)
    setFilled(null)
  }
  const shown = filled ?? ''
  const canFill = changed && ready && text !== '' && filled === null

  // 비워진 상태가 먼저 렌더되도록 한 틱 뒤에 채운다. 타이머는 정리한다.
  useEffect(() => {
    if (!canFill) return
    const timer = setTimeout(() => setFilled(text), 0)
    return () => clearTimeout(timer)
    // conditionKey 도 본다 — 채우는 타이머가 돈 바로 그 렌더에서 키가 바뀌면(빠른 연속 입력) canFill·text 가 그대로라
    // 효과가 다시 돌지 않아 비운 채로 남았다(WP-2516).
  }, [canFill, text, conditionKey])

  return (
    // fixed top-0 left-0 — 스크롤·레이아웃에 영향 주지 않는 WP-1862 관례(load-more-footer 안내와 같다).
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only fixed top-0 left-0"
      data-testid={testId}
    >
      {shown}
    </div>
  )
}
