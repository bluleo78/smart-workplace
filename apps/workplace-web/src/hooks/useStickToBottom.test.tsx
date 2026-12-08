// useStickToBottom 최초 위치 확정 테스트(WP-2550) — 행을 나눠 그리면 첫 15행이 화면을 못 채울 수 있다.
// 그 뒤 나머지 행이 그려지며 depKey(여기선 rowsComplete 가 든 키)가 바뀌어야 최초 위치 잡기가 다시 돌아 확정된다.
// 확정이 안 된 채 남으면 위로 올려 읽던 사람이 다음 depKey 변화(새 메시지·앞 페이지)에 바닥으로 끌려간다.
import { act, fireEvent, render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useStickToBottom } from './useStickToBottom'

/** scrollHeight·clientHeight 를 지정한 값으로 고정해 jsdom 에서 기하를 흉내 낸다. */
function setGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight })
}

function Probe({ depKey }: { depKey: string }) {
  const ref = useStickToBottom(depKey)
  return (
    <div ref={ref} data-testid="scroller">
      <div />
    </div>
  )
}

/** 첫 배치가 화면을 못 채운 채 시작해, 나머지를 그린 뒤(내용이 넘침) 위로 올려 읽다가 depKey 가 바뀌는 흐름. */
function scenario(completionChangesDepKey: boolean) {
  const view = render(<Probe depKey="15:x:false" />)
  const el = view.getByTestId('scroller')
  // 첫 15행 — 화면을 못 채움(넘치지 않음).
  setGeometry(el, 100, 100)
  view.rerender(<Probe depKey="15:x:false" />)
  // 나머지 행이 그려져 내용이 넘친다. 이때 depKey 가 바뀌는지가 이 테스트의 변수.
  setGeometry(el, 500, 100)
  view.rerender(<Probe depKey={completionChangesDepKey ? '50:x:true' : '15:x:false'} />)
  // 사용자가 위로 올려 읽는다.
  act(() => {
    el.scrollTop = 120
    fireEvent.wheel(el, { deltaY: -50 })
    fireEvent.scroll(el)
  })
  // 뒤늦은 메시지·앞 페이지 도착 — depKey 가 바뀐다.
  view.rerender(<Probe depKey="51:y:true" />)
  return el
}

describe('useStickToBottom 최초 위치 확정과 나눠 그리기', () => {
  test('나눠 그리기가 끝날 때 depKey 가 바뀌면 확정돼, 위로 올려 읽던 사람이 뒤늦은 depKey 변화에 끌려가지 않는다', () => {
    expect(scenario(true).scrollTop).toBe(120)
  })

  test('대조: 끝날 때 depKey 가 안 바뀌면 확정이 미뤄져 뒤늦은 변화에 바닥으로 끌려간다(이전 결함)', () => {
    expect(scenario(false).scrollTop).toBe(500)
  })
})
