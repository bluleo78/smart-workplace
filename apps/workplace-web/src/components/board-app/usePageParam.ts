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
