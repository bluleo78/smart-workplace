// 저장 회차 훅(WP-3427) — 한 번만 시작, 실패 뒤 풀기, 늦게 끝난 앞 저장이 새 회차를 건드리지 않기.
import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'

import { type SaveAttempt, useSaveSession } from './useSaveSession'

function setup(props: { open: boolean; target?: number } = { open: true }) {
  const view = renderHook((p: { open: boolean; target?: number }) => useSaveSession(p.open, p.target), { initialProps: props })
  const begin = () => {
    let attempt: SaveAttempt | null = null
    act(() => { attempt = view.result.current.begin() })
    return attempt as SaveAttempt | null
  }
  return { ...view, begin }
}

test('저장 중에는 다시 시작하지 않고, 실패해 풀면 다시 시작한다', () => {
  const { result, begin } = setup()
  const first = begin()!
  expect(result.current.saving).toBe(true)
  expect(begin()).toBeNull()
  act(() => first.release())
  expect(result.current.saving).toBe(false)
  expect(begin()).not.toBeNull()
})

test('닫힌 창에서는 시작하지 않고, 닫히는 동안에는 잠긴 채다가 다시 열면 풀린다', () => {
  const { result, rerender, begin } = setup()
  begin()
  rerender({ open: false })
  expect(result.current.saving).toBe(true)
  expect(begin()).toBeNull()
  rerender({ open: true })
  expect(result.current.saving).toBe(false)
})

test('다시 연 창의 저장을 앞 저장이 풀거나 자기 창으로 보지 않는다', () => {
  const { result, rerender, begin } = setup()
  const first = begin()!
  rerender({ open: false })
  rerender({ open: true })
  const second = begin()!
  expect(first.isCurrent()).toBe(false)
  act(() => first.release())
  expect(result.current.saving).toBe(true)
  expect(second.isCurrent()).toBe(true)
})

test('열린 채 대상이 바뀌거나 언마운트돼도 회차가 끝난다', () => {
  const { rerender, unmount, begin } = setup({ open: true, target: 1 })
  const first = begin()!
  rerender({ open: true, target: 2 })
  expect(first.isCurrent()).toBe(false)
  const second = begin()!
  unmount()
  expect(second.isCurrent()).toBe(false)
})
