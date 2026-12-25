// 테스트 공용 — 입력 대화상자 Enter 제출 테스트의 대기·닫힘 애니메이션 도우미(WP-3427).
import { act, fireEvent } from '@testing-library/react'
import { expect, onTestFinished } from 'vitest'

import { gate } from './loadErrorRetry'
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

/** 닫히는 중인 창이 남아 있고 열었을 때의 글이 그대로인지 본다(WP-3479). `keepClosingDialogContent` 와 함께 쓴다. */
export function expectClosingWith(dialog: HTMLElement, texts: string[]) {
  expect(dialog).toBeInTheDocument()
  expect(dialog).toHaveAttribute('data-state', 'closed')
  for (const text of texts) expect(dialog).toHaveTextContent(text)
}

/** 손으로 여는 문 — 응답을 붙들어 저장 중 화면을 보거나, 창을 닫은 뒤 앞 저장을 끝낼 때 쓴다. */
export function createGate() {
  const { promise, release } = gate()
  return { opened: promise, release: () => act(() => release()) }
}

/** 누르고 있는 Enter 의 반복 입력은 단추의 클릭·입력칸의 제출이 되지 않는다 — 저장이 실패해 풀리는 순간 다시 저장되지 않게(WP-3427). */
export function expectHeldEnterIgnored(el: HTMLElement) {
  expect(fireEvent.keyDown(el, { key: 'Enter', repeat: true })).toBe(false)
  expect(pressEnter(el)).toBe(true)
}

/** 저장 중 단추 — disabled 로 꺼지지 않아 초점이 남고, 바쁨만 알린다(09-form-patterns 「저장 중 제출 단추」). */
export function expectBusyButton(button: HTMLElement) {
  expect(button).toBeEnabled()
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toHaveAttribute('aria-busy', 'true')
  expectHeldEnterIgnored(button)
}

/** 저장이 끝나(실패) 다시 누를 수 있는 단추. */
export function expectReadyButton(button: HTMLElement) {
  expect(button).toBeEnabled()
  expect(button).not.toHaveAttribute('aria-disabled')
  expectHeldEnterIgnored(button)
}
