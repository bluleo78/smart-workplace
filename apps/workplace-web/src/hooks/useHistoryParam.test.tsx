// useHistoryParam 의 마크 없는 진입 펴기(unmarkedEntry='expand', WP-1414) 중 「펴기를 건너뛴 경우」 — 훅 테스트.
// 펴기는 브라우저 key 와 라우터 위치 key 가 같을 때만 한다. 어긋나 건너뛰면 값을 숨긴 채 두지 말고
// 펴지 않은 채로 열어야 한다(숨긴 채면 ?chat=1 인데 서랍이 영영 안 보이고 여는 단추도 먹지 않는다).
// MemoryRouter 는 window.history 를 쓰지 않아 두 번째 항목의 key 가 브라우저 key("default")와 늘 어긋난다 — 이것으로 낡은 위치를 흉내 낸다.
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { BrowserRouter, MemoryRouter, useLocation } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { withStaleHistoryKey } from '@/test/history'

import { useHistoryParam } from './useHistoryParam'

function wrapper(entries: string[]) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        {children}
      </MemoryRouter>
    )
  }
}

describe('useHistoryParam — 마크 없는 진입 펴기를 건너뛰면 그대로 연다 (WP-1414)', () => {
  test('브라우저 key 가 라우터 위치와 어긋나면 펴지 않고 값을 보인다(주소도 그대로)', async () => {
    const { result } = renderHook(
      () => ({
        param: useHistoryParam('chat', { unmarkedEntry: 'expand', unmarkedEntryReady: true }),
        location: useLocation(),
      }),
      { wrapper: wrapper(['/inbox', '/projects/WP/issues/1?chat=1']) },
    )
    await waitFor(() => expect(result.current.param.value).toBe('1'))
    // 펴지 않았다 — 같은 주소·같은 항목.
    expect(result.current.location.pathname + result.current.location.search).toBe('/projects/WP/issues/1?chat=1')
  })

  test('준비 전(unmarkedEntryReady=false)에는 숨기지 않는다', () => {
    const { result } = renderHook(
      () => useHistoryParam('chat', { unmarkedEntry: 'expand', unmarkedEntryReady: false }),
      { wrapper: wrapper(['/inbox', '/projects/WP/issues/1?chat=1']) },
    )
    expect(result.current.value).toBe('1')
  })
})

// 라우터 밖 history.pushState({}) 로 쌓인 항목은 key 가 없어 react-router 위치 key 가 모두 'default' 다.
// 펴기 결정을 key 로 기억하면 두 번째 항목(다른 이슈 ?chat=1)부터 「이미 결정함」으로 보고 값을 숨긴 채 멈췄다
// (e2e chat-progress 「다른 이슈로 옮기면」 회귀). 위치마다 따로 결정해야 한다.
describe('useHistoryParam — key 없는 항목이 이어져도 위치마다 편다 (WP-1414)', () => {
  /** 라우터 밖에서 key 없는 항목을 쌓고 라우터에 알린다(e2e clientNavigate 와 같은 방식). */
  function pushKeyless(path: string) {
    act(() => {
      window.history.pushState({}, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
  }

  test('이슈 1 ?chat=1 을 편 뒤 이슈 2 ?chat=1 로 옮겨도 값이 보이고 다시 편다', async () => {
    window.history.replaceState(null, '', '/projects/WP/issues/2')
    const { result } = renderHook(
      () => ({
        param: useHistoryParam('chat', { unmarkedEntry: 'expand', unmarkedEntryReady: true }),
        location: useLocation(),
      }),
      { wrapper: ({ children }: { children: ReactNode }) => <BrowserRouter>{children}</BrowserRouter> },
    )

    pushKeyless('/projects/WP/issues/1?chat=1')
    await waitFor(() => expect(result.current.param.value).toBe('1'))
    expect(result.current.location.pathname).toBe('/projects/WP/issues/1')

    pushKeyless('/projects/WP/issues/2?chat=1')
    await waitFor(() => expect(result.current.param.value).toBe('1'))
    expect(result.current.location.pathname).toBe('/projects/WP/issues/2')
    // 편 결과 — 열린 항목에 마크가 있다(펴지 않고 건너뛴 게 아니다).
    expect(result.current.location.state).toEqual({ 'historyParam:chat': expect.any(Number) })
  })
})

// WP-2745 — open 의 반환값: 주소 전이를 실제로 일으켰는지. 호출부(일정 페이지)가 「전이 대기」 기록을 이 값으로만 남긴다 —
// 전이가 안 일어났는데 기록을 남기면 주소가 안 바뀌는 채 기록이 영구히 남아 재조회가 꺼진다.
describe('useHistoryParam — open 이 주소 전이를 일으켰는지 돌려준다 (WP-2745)', () => {
  test('닫힌 상태에서 열면 true 이고 주소가 바뀐다, 이미 같은 값이면 false 이고 주소는 그대로다', async () => {
    window.history.replaceState(null, '', '/calendar')
    const { result } = renderHook(
      () => ({ param: useHistoryParam('eventId'), location: useLocation() }),
      { wrapper: ({ children }: { children: ReactNode }) => <BrowserRouter>{children}</BrowserRouter> },
    )

    // 닫힘 → 열기(push) — 전이를 일으켰다.
    let navigated: boolean | undefined
    act(() => {
      navigated = result.current.param.open('7')
    })
    expect(navigated).toBe(true)
    await waitFor(() => expect(result.current.param.value).toBe('7'))
    expect(result.current.location.search).toBe('?eventId=7')

    // 열린 상태에서 다른 값 — replace 전이도 true 다.
    act(() => {
      navigated = result.current.param.open('8')
    })
    expect(navigated).toBe(true)
    await waitFor(() => expect(result.current.param.value).toBe('8'))

    // 같은 값을 다시 열면 계획이 none — 전이가 없으므로 false.
    act(() => {
      navigated = result.current.param.open('8')
    })
    expect(navigated).toBe(false)
    expect(result.current.location.search).toBe('?eventId=8')
  })

  test('브라우저 key 가 라우터 위치와 어긋난 낡은 위치에서는 false 이고 주소도 그대로다', async () => {
    // 브라우저 key 를 일부러 어긋나게 둔다 — 이전 전이가 아직 안 닿은 낡은 위치를 흉내 낸다(MemoryRouter 의 위치 key 와 절대 같지 않은 값).
    // withStaleHistoryKey 가 끝나면(단언이 실패해도) 원래 state 로 되돌린다.
    await withStaleHistoryKey(() => {
      const { result } = renderHook(
        () => ({ param: useHistoryParam('eventId'), location: useLocation() }),
        { wrapper: wrapper(['/calendar', '/calendar?eventId=7']) },
      )

      let navigated: boolean | undefined
      act(() => {
        navigated = result.current.param.open('8')
      })
      expect(navigated).toBe(false)
      expect(result.current.location.search).toBe('?eventId=7')
    })
  })
})

// WP-3019 — close 의 반환값: 닫기 전이를 실제로 일으켰는지. 메일 상세는 닫힌 때만 초점 받을 행을 예약한다 —
// 무동작 닫기 뒤에 예약이 남으면 나중의 다른 닫기(뒤로·Esc)가 엉뚱한 행으로 초점을 옮긴다.
describe('useHistoryParam — close 가 닫기 전이를 일으켰는지 돌려준다 (WP-3019)', () => {
  test('열린 상태에서 닫으면 true 이고 값이 비워진다, 같은 위치에서 다시 닫으면 false 다', async () => {
    window.history.replaceState(null, '', '/mail/1')
    const { result } = renderHook(
      () => ({ param: useHistoryParam('messageId'), location: useLocation() }),
      { wrapper: ({ children }: { children: ReactNode }) => <BrowserRouter>{children}</BrowserRouter> },
    )
    act(() => {
      result.current.param.open('7')
    })
    await waitFor(() => expect(result.current.param.value).toBe('7'))

    // 같은 렌더의 close 를 두 번 — 첫 번째만 전이를 일으키고, 두 번째는 같은 위치라 무동작이다.
    const close = result.current.param.close
    let first: boolean | undefined
    let second: boolean | undefined
    act(() => {
      first = close()
      second = close()
    })
    expect(first).toBe(true)
    expect(second).toBe(false)
    await waitFor(() => expect(result.current.param.value).toBeNull())
  })

  test('브라우저 key 가 라우터 위치와 어긋난 낡은 위치에서는 false 이고 주소도 그대로다', async () => {
    await withStaleHistoryKey(() => {
      const { result } = renderHook(
        () => ({ param: useHistoryParam('messageId'), location: useLocation() }),
        { wrapper: wrapper(['/mail/1', '/mail/1?messageId=7']) },
      )
      let closed: boolean | undefined
      act(() => {
        closed = result.current.param.close()
      })
      expect(closed).toBe(false)
      expect(result.current.location.search).toBe('?messageId=7')
    })
  })

  // 리뷰 후속: URL 에 키가 이미 없으면 닫을 것이 없다 — 늦게 온 응답이 낡은 상세를 닫으려 해도 초점 예약이 생기지 않게 false.
  test('이미 닫힌 상태에서 닫으면 false 이고, 뒤이은 열기·닫기는 그대로 된다', async () => {
    window.history.replaceState(null, '', '/mail/1')
    const { result } = renderHook(
      () => ({ param: useHistoryParam('messageId'), location: useLocation() }),
      { wrapper: ({ children }: { children: ReactNode }) => <BrowserRouter>{children}</BrowserRouter> },
    )
    let closed: boolean | undefined
    act(() => {
      closed = result.current.param.close()
    })
    expect(closed).toBe(false)
    expect(result.current.location.search).toBe('')
    // 무동작 닫기가 이 위치의 가드를 잡지 않았는지 — 열고 닫으면 정상 전이다.
    act(() => {
      result.current.param.open('7')
    })
    await waitFor(() => expect(result.current.param.value).toBe('7'))
    act(() => {
      closed = result.current.param.close()
    })
    expect(closed).toBe(true)
    await waitFor(() => expect(result.current.param.value).toBeNull())
  })
})
