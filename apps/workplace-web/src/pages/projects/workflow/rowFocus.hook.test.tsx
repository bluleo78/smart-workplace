// useRowFocus — 거절·지연된 변경 뒤 초점 요청을 남기지 않는다(WP-2194)
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useRowFocus } from './rowFocus'

it('useRowFocus_moveThenOtherYamlThenExpected_dropsRequest', () => {
  const { result, rerender } = renderHook(({ yaml }) => useRowFocus(yaml), { initialProps: { yaml: 'a' } })
  act(() => result.current.afterMove(2, -1, 'b'))
  // 부모가 거절하고 다른 변경이 들어온다
  rerender({ yaml: 'c' })
  // 우연히 기대 YAML 로 돌아와도 초점 요청은 이미 버려졌다
  rerender({ yaml: 'b' })
  expect(result.current.rowFocus(1).focusDir).toBeUndefined()
})

it('useRowFocus_moveThenExpectedYaml_focusesRow', () => {
  const { result, rerender } = renderHook(({ yaml }) => useRowFocus(yaml), { initialProps: { yaml: 'a' } })
  act(() => result.current.afterMove(2, -1, 'b'))
  rerender({ yaml: 'b' })
  expect(result.current.rowFocus(1).focusDir).toBe(-1)
})

it('useRowFocus_removeLastRowButParentIgnores_doesNotFocusAdd', () => {
  const { result, rerender } = renderHook(({ yaml }) => useRowFocus(yaml), { initialProps: { yaml: 'a' } })
  const add = document.createElement('button')
  document.body.appendChild(add)
  result.current.addRef.current = add
  act(() => result.current.afterRemove(0, 1, 'b'))
  rerender({ yaml: 'a' })
  expect(document.activeElement).not.toBe(add)
  // 반영되면 그때 초점이 간다
  rerender({ yaml: 'b' })
  expect(document.activeElement).toBe(add)
})
