// 붙잡기 저장소(WP-3477) — 접근이 정상인 동안에는 붙잡기가 걸렸다 풀려도 부모(프로젝트 화면)가 다시 그려지지 않는다.
import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { UnsavedHoldProvider, useHoldScreenWhileUnsaved, useUnsavedHold } from './unsavedHold'

test('접근이 정상이면 붙잡기 변화로 부모를 다시 그리지 않고, 접근을 잃으면 붙잡는 중인지 따라간다', () => {
  let parentRenders = 0
  let setUnsaved!: (v: boolean) => void
  let lose!: () => void

  function Child() {
    const [unsaved, set] = useState(false)
    setUnsaved = set
    const accessLost = useHoldScreenWhileUnsaved(unsaved)
    return <span data-testid="child">{String(accessLost)}</span>
  }
  const child = <Child />
  function Parent() {
    const [lost, setLost] = useState(false)
    lose = () => setLost(true)
    const { register, held } = useUnsavedHold(lost)
    parentRenders++
    return (
      <UnsavedHoldProvider register={register} accessLost={lost}>
        <span data-testid="held">{String(held)}</span>
        {child}
      </UnsavedHoldProvider>
    )
  }
  render(<Parent />)
  const before = parentRenders

  act(() => setUnsaved(true))
  act(() => setUnsaved(false))
  act(() => setUnsaved(true))
  expect(parentRenders).toBe(before)

  act(() => lose())
  expect(screen.getByTestId('held')).toHaveTextContent('true')
  expect(screen.getByTestId('child')).toHaveTextContent('true')

  act(() => setUnsaved(false))
  expect(screen.getByTestId('held')).toHaveTextContent('false')
})
