import { useMemo, useState } from 'react'

import type { WorkflowProblem } from '@/lib/workflows'

/**
 * 줄 순번이 바뀌는 편집(옮기기·지우기) 직후의 검사 문제 숨김 — 시작 단계 절과 트리거 절이 함께 쓴다.
 * 옮기기·지우기 직전에 받아 둔 검사 문제의 줄 순번은 옛 순서 기준이라 다음 검사 결과가 오기 전까지 다른 줄에 잘못 붙는다.
 * 그래서 순번 붙은 문제(isIndexed)는 숨긴다. 검사 결과는 매번 새 객체로 오므로 객체가 바뀌면 다시 보인다
 * (부모가 넘기는 배열은 YAML 이 바뀔 때도 새로 만들어져 배열 자체로는 「새 결과」를 알 수 없다).
 * 숨김을 푸는 때는 둘뿐이다(WP-2179 리뷰): 새 검사 결과가 왔을 때(숨긴 객체가 하나도 안 남음), YAML 이 옮기기 전 글과 정확히 같아졌을 때
 * (되돌리기 — 그 문제들이 다시 맞는다). 옮긴 뒤 검사 전의 다른 편집·부모의 정규화로는 풀지 않는다 — 옛 순번 문제가 엉뚱한 줄에 붙는다.
 * before 는 숨김이 이어지는 동안 처음 옮기기 전 글을 지킨다(여러 번 옮긴 뒤 한 번에 되돌려도 풀리게).
 */
export function useStaleProblems<T extends { problem: WorkflowProblem }>(yaml: string, problems: T[], isIndexed: (p: T) => boolean) {
  const [stale, setStale] = useState<{ before: string; problems: ReadonlySet<WorkflowProblem> } | null>(null)
  // 새 검사 결과가 오면 숨긴 객체가 하나도 맞지 않아 저절로 아무것도 숨기지 않는다 — 그 경우는 상태를 지우지 않아도 된다.
  // 되돌리기(YAML === before)만은 지운다 — 남겨 두면 되돌린 뒤 검사 전의 다른 편집에서 같은 문제 객체가 다시 숨는다(렌더 중 상태 보정, 갱신 한 번)
  if (stale !== null && yaml === stale.before) setStale(null)
  const hidden = stale !== null && yaml !== stale.before && problems.some((p) => stale.problems.has(p.problem)) ? stale : null
  /** 옮기기·지우기 직전에 부른다 — 이미 숨기는 중이면 처음 글(before)을 이어 쓴다 */
  const hideCurrentProblems = () => setStale({ before: hidden?.before ?? yaml, problems: new Set(problems.map((p) => p.problem)) })
  // 같은 문제·숨김의 재렌더(펼침 등)에서는 다시 거르지 않는다
  const shown = useMemo(
    () => (hidden === null ? problems : problems.filter((p) => !isIndexed(p) || !hidden.problems.has(p.problem))),
    // isIndexed 는 호출부가 매 렌더 새로 만드는 단순 판정이라 deps 에서 뺀다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [problems, hidden],
  )
  return { shown, hideCurrentProblems }
}
