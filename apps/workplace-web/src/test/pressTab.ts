import { act } from '@testing-library/react'

/**
 * 탭을 마우스로 한 번 누른 브라우저를 흉내 낸다(WP-3433) — mousedown 과 focus 가 다시 그리기 전에 잇달아 온다.
 * Radix Tabs 는 두 이벤트 모두에서 onValueChange 를 부른다. user.click 은 둘 사이에 다시 그릴 수 있어
 * 「두 번 불림」이 재현되지 않으므로, 한 act 안에서 잇달아 일으킨다.
 */
export function pressTab(tab: HTMLElement): void {
  act(() => {
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    tab.focus()
  })
}
