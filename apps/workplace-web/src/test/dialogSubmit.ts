// 테스트 공용 — 입력 대화상자 Enter 제출 테스트의 대기·닫힘 애니메이션 도우미(WP-3427).
import { act, fireEvent } from '@testing-library/react'
import { onTestFinished } from 'vitest'

import { settleAbsence } from './nextFrames'

/** 요청이 나갔다면 도착할 만큼 기다린다 — 「안 보냄」·「한 번만」 단언용. */
export const settle = () => settleAbsence(50)

/** Enter 를 한 번 누른다 — 기본 동작을 막았으면 false 를 돌려준다(fireEvent 와 같다). */
export const pressEnter = (el: HTMLElement) => fireEvent.keyDown(el, { key: 'Enter' })

/** 같은 틱에 Enter 를 두 번 누른다 — 사이에 다시 그리지 않아, 두 번째는 ref 막기만 거를 수 있다. */
export function pressEnterTwiceSameTick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

/**
 * 닫히는 대화상자 내용을 DOM 에 남긴다 — jsdom 에는 애니메이션이 없어, 열림·닫힘의 animation-name 을 달리 주어
 * Radix 가 animationend 를 기다리게 한다. 주입한 스타일은 그 테스트가 끝날 때 지운다.
 */
export function keepClosingDialogContent() {
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent = '[data-state="open"] { animation-name: enter } [data-state="closed"] { animation-name: exit }'
  onTestFinished(() => style.remove())
}
