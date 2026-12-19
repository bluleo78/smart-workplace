import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import {
  MobilePageHeadingContext,
  useHasMobilePageHeading,
  useRegisterMobilePageHeading,
} from './MobilePageHeadingContext'

/** 주어진 값으로 문맥 제공자를 감싸는 renderHook 용 wrapper. */
function wrapperWith(hasPageHeading: boolean, register: () => () => void) {
  return ({ children }: { children: ReactNode }) => (
    <MobilePageHeadingContext.Provider value={{ hasPageHeading, register }}>{children}</MobilePageHeadingContext.Provider>
  )
}

/** 모바일 본문 제목 문맥 — 등록 훅과 조회 훅이 제공자 유무·enabled 변화에 맞게 동작하는지 확인한다. */
describe('MobilePageHeadingContext', () => {
  it('제공자가 없으면 등록하지 않고 본문 제목 없음으로 본다', () => {
    const { result } = renderHook(() => {
      useRegisterMobilePageHeading(true)
      return useHasMobilePageHeading()
    })

    expect(result.current).toBe(false)
  })

  it('enabled 가 참이면 등록하고, 거짓이 되거나 사라지면 해제한다', () => {
    const unregister = vi.fn()
    const register = vi.fn(() => unregister)
    const wrapper = wrapperWith(false, register)

    const { rerender, unmount } = renderHook(
      ({ enabled }: { enabled: boolean }) => useRegisterMobilePageHeading(enabled),
      { wrapper, initialProps: { enabled: true } },
    )
    expect(register).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    expect(unregister).toHaveBeenCalledTimes(1)

    rerender({ enabled: true })
    expect(register).toHaveBeenCalledTimes(2)

    unmount()
    expect(unregister).toHaveBeenCalledTimes(2)
  })

  it('제공자 값의 hasPageHeading 을 돌려준다', () => {
    const wrapper = wrapperWith(true, vi.fn(() => vi.fn()))

    const { result } = renderHook(() => useHasMobilePageHeading(), { wrapper })

    expect(result.current).toBe(true)
  })
})
