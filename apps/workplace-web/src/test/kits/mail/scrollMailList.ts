// 메일 목록 창 렌더링 테스트 도우미(WP-3280) — jsdom 은 레이아웃이 없어 스크롤 상태를 흉내 낸다.
import { fireEvent, screen } from '@testing-library/react'

/** 목록을 멀리(9,000px) 내려 창을 옮긴다 — 앞쪽 행이 범위 밖이 된다. */
export function scrollMailListFar() {
  const scroller = screen.getByTestId('mail-list-scroll')
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 800 })
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => 9000, set: () => {} })
  // 목록 윗면도 스크롤한 만큼 올라가야 목록 시작 위치가 0 으로 재어진다.
  screen.getByTestId('mail-list-items').getBoundingClientRect = () => new DOMRect(0, -9000, 0, 0)
  fireEvent.scroll(scroller)
}
