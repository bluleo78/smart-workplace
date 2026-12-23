// 라우터 위치 붙들기(WP-3321·WP-3340) — 위치 transition 이 브라우저 히스토리보다 늦게 화면에 닿는 상황을 테스트에서 만든다.
import { act } from '@testing-library/react'
import { use } from 'react'
import { useLocation } from 'react-router-dom'

import { liveHistoryKey } from '@/lib/historyParam'
import { settleHistory } from '@/test/history'

// 붙든 동안 baseKey 가 아닌 위치를 그리려 하면 promise 로 멈춰, 새 위치가 화면에 반영되지 않는다.
let hold: { baseKey: string; promise: Promise<void> } | null = null

/** 라우터·Suspense 안, 붙들 화면 곁에 둔다. */
export function Gate() {
  const { key } = useLocation()
  if (hold && key !== hold.baseKey) use(hold.promise)
  return null
}

/** 지금 위치(그려진 것과 브라우저가 같을 때 부른다)에 라우터를 붙든다 — 돌려주는 함수가 풀고, 밀린 이동이 끝날 때까지 기다린다. */
export function holdLocation() {
  let resolve!: () => void
  hold = { baseKey: liveHistoryKey(), promise: new Promise<void>((r) => (resolve = r)) }
  return async () => {
    await act(async () => {
      hold = null
      resolve()
    })
    await act(settleHistory)
  }
}

/** 붙든 채 끝난 테스트가 다음 테스트를 막지 않게 — afterEach 용. */
export function clearLocationHold() {
  hold = null
}
