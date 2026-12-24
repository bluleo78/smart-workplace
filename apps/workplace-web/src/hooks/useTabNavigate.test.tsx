// useTabNavigate(WP-3433) — 주소가 값인 Radix 탭을 작은 화면으로 띄워 방문 기록 수(history.state.idx)를 센다.
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, test } from 'vitest'

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { currentHistoryIdx } from '@/lib/historyParam'
import { goBack } from '@/test/history'
import { pressTab } from '@/test/pressTab'

import { useTabNavigate } from './useTabNavigate'

/** 탭 값 = pathname 인 화면 — paths 의 키는 탭 이름, 값은 그 탭이 가는 주소. */
function TabScreen({ paths }: { paths: Record<string, string> }) {
  const { pathname } = useLocation()
  const go = useTabNavigate()
  return (
    <Tabs value={pathname.slice(1)} onValueChange={(v) => go(paths[v])}>
      <TabsList aria-label="화면">
        {Object.keys(paths).map((name) => (
          <TabsTrigger key={name} value={name}>
            {name}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

function renderTabs(paths: Record<string, string> = { a: '/a', b: '/b', c: '/c' }) {
  render(
    <BrowserRouter>
      <TabScreen paths={paths} />
    </BrowserRouter>,
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })

describe('useTabNavigate', () => {
  beforeEach(() => window.history.replaceState(null, '', '/a'))

  test('한 번 누르면 기록이 하나만 쌓이고 뒤로 가기 한 번에 앞 탭으로 돌아온다', async () => {
    renderTabs()
    const start = currentHistoryIdx()!
    pressTab(tab('b'))
    expect(currentHistoryIdx()).toBe(start + 1)

    await goBack()
    await waitFor(() => expect(tab('a')).toHaveAttribute('aria-selected', 'true'))

    // 한 번 막은 것이 남지 않는다 — 돌아온 뒤 같은 탭을 다시 누르면 다시 이동한다.
    act(() => tab('a').focus())
    pressTab(tab('b'))
    expect(window.location.pathname).toBe('/b')
    expect(currentHistoryIdx()).toBe(start + 1)
  })

  test('화살표로 옮기면 옮긴 탭마다 기록이 하나씩 쌓인다', async () => {
    renderTabs()
    const user = userEvent.setup()
    const start = currentHistoryIdx()!
    act(() => tab('a').focus())
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(tab('b')).toHaveAttribute('aria-selected', 'true'))
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(tab('c')).toHaveAttribute('aria-selected', 'true'))
    expect(currentHistoryIdx()).toBe(start + 2)
  })

  test('인코딩이 필요한 검색어가 있어도 한 번만 이동한다', () => {
    renderTabs({ a: '/a', b: '/b?q=가 나' })
    const start = currentHistoryIdx()!
    pressTab(tab('b'))
    expect(currentHistoryIdx()).toBe(start + 1)
    expect(new URLSearchParams(window.location.search).get('q')).toBe('가 나')
  })

  test('경로가 같아도 검색어가 다르면 이동한다', () => {
    renderTabs({ z: '/a?x=1', a: '/a' })
    const start = currentHistoryIdx()!
    pressTab(tab('z'))
    expect(currentHistoryIdx()).toBe(start + 1)
    expect(window.location.search).toBe('?x=1')
  })
})
