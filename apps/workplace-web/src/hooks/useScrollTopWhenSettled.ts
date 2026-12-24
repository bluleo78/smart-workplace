// 새 조건의 결과가 실제로 보이게 되면 스크롤을 맨 위로(WP-1049).
// 조건을 바꾸면 이전 결과를 흐리게 둔 채 새 결과를 받는다(RefreshingResults). 스크롤 컨테이너가 그대로 남으므로
// 새 결과가 들어오는 순간 맨 위로 올려야 예전(스켈레톤으로 바꿨다 다시 그리던 때)처럼 새 목록이 첫 줄부터 보인다.
// 흐린 동안 올리면 이전 목록이 한 번 튀므로, 기준 키는 자리채움이 끝난 때에만 바뀐다(렌더 중 조건부 setState — 효과 왕복 없음).
import { useLayoutEffect, useState } from 'react'

/** 반환값 = 마지막으로 맨 위로 올린 기준 키(settled) — 같은 커밋의 다른 효과(스크롤 앵커)가 「위로 간 커밋」을 알아보는 신호로 쓴다. pendingOnMount 로 붙어 아직 정착 전이면 ''. */
export function useScrollTopWhenSettled(
  el: HTMLElement | null,
  key: string,
  refreshing: boolean,
  options?: {
    /**
     * 붙을 때 이미 받는 중(refreshing)이면, 처음 받기가 끝날 때 한 번 더 맨 위로 간다(WP-3350).
     * 목록이 떨어졌다 새 조건으로 다시 붙는 화면(드라이브 휴지통에서 나가기)은 붙을 때 키가 이미 새 값이라 키 비교만으로는 알 수 없다.
     */
    pendingOnMount?: boolean
  },
): string {
  // null = 아직 정착한 적 없음 — 처음 받기가 끝나면 key 로 바뀌어 아래 효과가 다시 돈다.
  const [settled, setSettled] = useState<string | null>(() => (options?.pendingOnMount && refreshing ? null : key))
  if (!refreshing && settled !== key) setSettled(key)
  useLayoutEffect(() => {
    el?.scrollTo({ top: 0 })
  }, [settled, el])
  return settled ?? ''
}
