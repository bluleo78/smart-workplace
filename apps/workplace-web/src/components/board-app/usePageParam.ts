import { useEffect, useEffectEvent } from 'react'
import { useSearchParams } from 'react-router-dom'

/** 서버의 int 범위를 넘지 않게 막는 상한 — 이보다 큰 값은 어차피 마지막 쪽으로 보낸다. */
const MAX_PAGE = 1_000_000

/**
 * 주소의 ?page=(사람이 보는 1부터) ↔ 0부터 쓰는 값. 숫자가 아니거나 1 보다 작으면 첫 쪽.
 * setPage 의 replace 는 범위를 벗어난 주소를 고칠 때 — 뒤로 가기가 잘못된 쪽으로 돌아가지 않게.
 */
export function usePageParam() {
  const [params, setParams] = useSearchParams()
  const raw = params.get('page') ?? ''
  const page = /^\d+$/.test(raw) ? Math.min(Math.max(Number(raw), 1), MAX_PAGE) - 1 : 0
  const setPage = (next: number, { replace = false } = {}) =>
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        if (next > 0) sp.set('page', String(next + 1))
        else sp.delete('page')
        return sp
      },
      { replace },
    )
  return [page, setPage] as const
}

/**
 * 범위를 넘은 쪽 번호를 마지막 쪽으로 옮긴다 — 주소가 잘못됐거나 마지막 줄을 지워 그 쪽이 비었을 때. 옮기는 중이면 true.
 * 앞 결과를 이어 보이는 중(placeholder)에는 판단하지 않는다.
 */
export function useClampPage(
  query: { data?: { totalPages: number }; isPlaceholderData: boolean },
  page: number,
  setPage: (page: number, options?: { replace?: boolean }) => void,
) {
  const lastPage = query.data ? Math.max(query.data.totalPages - 1, 0) : 0
  const outOfRange = query.data != null && !query.isPlaceholderData && page > lastPage
  const clamp = useEffectEvent((to: number) => setPage(to, { replace: true }))
  useEffect(() => {
    if (outOfRange) clamp(lastPage)
  }, [outOfRange, lastPage])
  return outOfRange
}
