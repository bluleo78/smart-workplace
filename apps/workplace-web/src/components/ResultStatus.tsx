// WP-1943: 결과 문구를 스크린리더에 알리는 화면 밖(sr-only) live region — IssueResultStatus 의 범용판.
// 총계를 직접 조회하지 않고, 부르는 화면이 만든 조건 키·준비 여부·문구를 받는다.
import { useEffect, useState } from 'react'

/**
 * 결과 안내 영역. 화면에는 보이지 않는다.
 * - 첫 렌더의 conditionKey 는 읽지 않는다(announceInitial 이면 읽는다). 키가 한 번이라도 바뀐 뒤부터 안내한다
 *   (연락처 목록↔그룹 전환도 키가 달라져 이 규칙으로 안내가 이어진다 — 영역은 늘 하나만 마운트돼 있으므로).
 * - 키가 바뀌면 문구를 먼저 비우고, ready 이면서 text 가 있을 때 한 틱 뒤 채운다 — 같은 문구도 다시 낭독되게 한다.
 * - 같은 키에서 이미 알린 뒤 text 가 달라지면 문구는 새것으로 맞추되 그 갱신만 aria-live="off" 로 한다(WP-3395).
 *   낭독기로 훑으면 맞는 문구가 읽히고, 조작 중에 불쑥 읽히지는 않는다. 키가 바뀌면 polite 로 돌아온다.
 * - firstFill 은 그 키의 첫 안내만 미루거나(hold) 소리 없이 채운다(quiet) — 이미 알린 뒤의 갱신은 막지 않는다(WP-3417).
 */
export function ResultStatus({
  conditionKey,
  ready,
  text,
  testId,
  announceInitial = false,
  firstFill = 'announce',
}: {
  conditionKey: string
  ready: boolean
  text: string
  testId: string
  /** 첫 렌더의 결과도 알린다 — 검색어가 든 채로 열리는 팝업처럼, 열린 순간의 결과가 사용자의 조작 결과일 때(WP-3295). */
  announceInitial?: boolean
  /** 그 키의 첫 안내 — announce(기본) 읽는다, hold 아직 확정되지 않은 결과라 미룬다, quiet 다른 곳이 이미 읽은 결과라 문구만 채운다. */
  firstFill?: 'announce' | 'hold' | 'quiet'
}) {
  // 렌더 중 상태 보정 패턴 — 키가 처음 바뀐 순간부터 안내를 켠다(한 번 켜면 유지).
  // filled = 알린 문구. key 비교는 조건이 바뀌는 순간 늦게 돈 옛 타이머의 문구를 거르고,
  // quiet 는 문구와 같은 상태에 두어 aria-live 가 같은 렌더에서 바뀌게 한다.
  const [filled, setFilled] = useState<{ key: string; text: string; quiet: boolean } | null>(null)
  const current = filled?.key === conditionKey ? filled : null
  const filledText = current?.text ?? null
  const [prevKey, setPrevKey] = useState(conditionKey)
  const [changed, setChanged] = useState(announceInitial)
  if (prevKey !== conditionKey) {
    setPrevKey(conditionKey)
    setChanged(true)
    // 비우지 않으면, 다른 조건이 채워지기 전에 돌아왔을 때 옛 문구가 quiet 인 채 되살아난다.
    setFilled(null)
  }
  // 문구가 같으면 아무것도 하지 않아 낭독 설정도 그대로 둔다. 빈 문구는 이미 알린 뒤에만 맞춘다(비우기) —
  // 드라이브에서 고른 항목이 거르기로 모두 가려지면 「선택 N개」가 남지 않게.
  const canFill = changed && ready && (filledText !== null || firstFill !== 'hold') && text !== (filledText ?? '')
  const quiet = filledText !== null || firstFill === 'quiet'

  // 비워진 상태가 먼저 렌더되도록 한 틱 뒤에 채운다. 타이머는 정리한다.
  useEffect(() => {
    if (!canFill) return
    const timer = setTimeout(() => setFilled({ key: conditionKey, text, quiet }), 0)
    return () => clearTimeout(timer)
    // conditionKey 도 본다 — 채우는 타이머가 돈 바로 그 렌더에서 키가 바뀌면(빠른 연속 입력) canFill·text 가 그대로라
    // 효과가 다시 돌지 않아 비운 채로 남았다(WP-2516).
  }, [canFill, text, conditionKey, quiet])

  return (
    // fixed top-0 left-0 — 스크롤·레이아웃에 영향 주지 않는 WP-1862 관례(load-more-footer 안내와 같다).
    <div
      role="status"
      aria-live={current?.quiet ? 'off' : 'polite'}
      aria-atomic="true"
      className="sr-only fixed top-0 left-0"
      data-testid={testId}
    >
      {filledText}
    </div>
  )
}
