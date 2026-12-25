// 일정 끌어 옮기기 테스트 도우미(WP-1328) — calendarEventMove·calendarLateResponse 테스트가 함께 쓴다.
import { fireEvent } from '@testing-library/react'
import { onTestFinished } from 'vitest'

/**
 * source 를 마우스로 눌러 target 위까지 끌고 놓는다 — dx·dy 는 누른 점에서 움직인 거리(px).
 * jsdom 의 getBoundingClientRect 는 0 이라 시간 그리드에서 옮긴 세로 거리 = dy 다. 놓은 뒤 브라우저처럼 click 도 쏜다.
 * jsdom 의 document 에는 elementFromPoint 가 없어 넣어 쓰고, 그 테스트가 끝나면 지운다.
 */
export function drag(source: HTMLElement, target: HTMLElement, { dx = 20, dy = 0, up = true } = {}) {
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })
  onTestFinished(() => {
    delete (document as { elementFromPoint?: unknown }).elementFromPoint
  })
  const at = (x: number, y: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y })
  fireEvent.pointerDown(source, at(100, 100))
  fireEvent.pointerMove(source, at(100 + dx / 2, 100 + dy / 2))
  fireEvent.pointerMove(source, at(100 + dx, 100 + dy))
  if (!up) return
  fireEvent.pointerUp(source, at(100 + dx, 100 + dy))
  fireEvent.click(source, { detail: 1 })
}
