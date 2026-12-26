// 이동 붙들기(WP-3640) — 붙드는 쪽이 둘(글 편집 화면 위의 새 이슈 창)일 때 어느 순서로 걷어도 라우터가 원래대로 돌아온다.
import { act, render } from '@testing-library/react'
import { useEffect } from 'react'
import { BrowserRouter, type NavigateFunction, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'

import { trackLocation } from '@/test/locationProbe'

import { useNavigationHold } from './useNavigationHold'

const held: { name: string; run: () => void }[] = []
let navigate: NavigateFunction
const { Tracked, location } = trackLocation('/a')

function Guard({ name, active }: { name: string; active: boolean }) {
  useNavigationHold(active, (run) => held.push({ name, run }))
  return null
}

function Probe() {
  const go = useNavigate()
  useEffect(() => {
    navigate = go
  })
  return null
}

const tree = (first: boolean, second: boolean) => (
  <BrowserRouter>
    <Tracked>
      <Probe />
      <Guard name="first" active={first} />
      <Guard name="second" active={second} />
    </Tracked>
  </BrowserRouter>
)

beforeEach(() => {
  held.length = 0
  window.history.replaceState(null, '', '/a')
})

describe('useNavigationHold', () => {
  it('먼저 건 쪽을 먼저 걷어도, 둘 다 걷으면 아무것도 붙들지 않는다', async () => {
    const view = render(tree(true, true))
    view.rerender(tree(false, true))
    view.rerender(tree(false, false))
    await act(async () => { await navigate('/b') })
    expect(held).toHaveLength(0)
    expect(location()).toBe('/b')
  })

  it('둘 다 걸려 있으면 나중 것부터 묻고, 실행하면 앞의 것에 이어 묻는다', async () => {
    render(tree(true, true))
    await act(async () => { await navigate('/b') })
    expect(held.map((h) => h.name)).toEqual(['second'])
    act(() => held[0].run())
    expect(held.map((h) => h.name)).toEqual(['second', 'first'])
    expect(location()).toBe('/a')
    act(() => held[1].run())
    expect(location()).toBe('/b')
  })
})
