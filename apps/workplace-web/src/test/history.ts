import { act } from '@testing-library/react'
import { vi } from 'vitest'

// 페이지 테스트의 세션 히스토리 도우미(WP-995) — setup.ts 도 쓰므로 App 을 불러오지 않는 작은 파일에 둔다.

/**
 * 밀린 히스토리 이동(history.back·go)이 끝날 때까지 기다린다 — jsdom 은 이동을 타이머 몇 개(이동 예약 → 문서 갱신 → popstate)에
 * 걸쳐 끝낸다. history.back() 으로 닫는 화면(시트·AI 시트)을 닫은 직후 다시 여는 테스트는 이걸 기다려야, 늦게 도착한 뒤로 가기가
 * 새로 연 화면을 닫지 않는다. 테스트 사이 정리(setup.ts)도 이걸 쓴다.
 */
export async function settleHistory() {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/** history.back() 을 부르고 이동이 끝날 때까지 기다린다 — 뒤로가기로 닫히는 화면 테스트의 공용 도우미. */
export async function goBack() {
  act(() => window.history.back())
  await settleHistory()
}

/** history.forward() 판 goBack. */
export async function goForward() {
  act(() => window.history.forward())
  await settleHistory()
}

/**
 * 브라우저 history key 를 라우터 위치 key 와 어긋나게 둔 채 fn 을 실행한다(WP-2745) — 앞선 전이가 아직 안 닿은 「낡은 위치」를 흉내 낸다
 * (useHistoryParam 의 스냅숏이 null 이 돼 open 이 무동작). 같은 jsdom 창을 뒤 테스트가 쓰므로 fn 이 던져도(단언 실패 포함) finally 에서 원래 state 로 되돌린다.
 */
export async function withStaleHistoryKey<T>(fn: () => T | Promise<T>): Promise<T> {
  const prev = window.history.state as object | null
  window.history.replaceState({ ...(prev ?? {}), key: 'stale-key' }, '', window.location.href)
  try {
    return await fn()
  } finally {
    window.history.replaceState(prev, '', window.location.href)
  }
}

/**
 * jsdom 에 없는 Navigation API 를 심는다(WP-3430) — 상위 창 항목 key 는 e0 부터 entries 개, 지금은 index(기본 마지막).
 * traverse 는 traverseTo 의 결과(기본 성공). 쓴 테스트는 afterEach 에서 removeNavigation 으로 치운다.
 */
export function installNavigation(
  entries: number,
  { index = entries - 1, traverse = () => Promise.resolve() }: { index?: number; traverse?: () => Promise<unknown> } = {},
) {
  const traverseTo = vi.fn((key: string) => {
    void key
    return { committed: traverse(), finished: traverse() }
  })
  Object.defineProperty(window, 'navigation', {
    configurable: true,
    value: {
      entries: () => Array.from({ length: entries }, (_, i) => ({ key: `e${i}` })),
      currentEntry: { index },
      traverseTo,
    },
  })
  return traverseTo
}

export function removeNavigation() {
  Reflect.deleteProperty(window, 'navigation')
}
