// 터치 길게 누르기 공용 도우미(WP-2432) — 행 길게 누르기(useLongPressCapture)를 쓰는 모바일 페이지 테스트가 같이 쓴다.
import { fireEvent } from '@testing-library/react'

/**
 * 길게 누르기 — 손가락을 댄 채 브라우저가 contextmenu 를 보내고(안드로이드·크롬 터치 에뮬레이션과 같은 순서) 뗀다.
 * useLongPressCapture 는 터치 pointerdown 에서 「발동함」 표식을 새로 걸고, contextmenu 로 발동하며, 뗄 때의 click 을 삼킨다.
 * 발동 뒤엔 시트(모달)가 떠 body 가 pointer-events:none 이라 user-event 로는 뗄 수 없어 브라우저가 보내는 순서대로 직접 보낸다.
 */
export function longPress(target: HTMLElement) {
  fireEvent.pointerDown(target, { pointerType: 'touch', button: 0 })
  fireEvent.contextMenu(target)
  fireEvent.pointerUp(target, { pointerType: 'touch' })
  fireEvent.click(target)
}
