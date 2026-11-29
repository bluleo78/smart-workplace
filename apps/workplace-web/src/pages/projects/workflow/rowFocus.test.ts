// 서랍 줄 위로·아래로·삭제 뒤 초점 요청 계산(WP-2194)
// @vitest-environment jsdom
import { expect, it } from 'vitest'

import { DISABLED_REASON_WRAPPER_ATTR } from '@/hooks/useDialogFocusRestore'

import { focusAddButton, focusAfterMove, focusAfterRemove } from './rowFocus'

/** 이유 감싸개 안의 꺼진 단추를 만든다 — tabIndex 는 감싸개가 이유를 가질 때만 0 */
function mountDisabledAdd(tabIndex: number) {
  const wrapper = document.createElement('span')
  wrapper.setAttribute(DISABLED_REASON_WRAPPER_ATTR, '')
  wrapper.tabIndex = tabIndex
  const button = document.createElement('button')
  button.disabled = true
  wrapper.appendChild(button)
  document.body.appendChild(wrapper)
  return { wrapper, button }
}

it('focusAddButton_wrapperTabIndexMinusOne_doesNotFocus', () => {
  const { wrapper, button } = mountDisabledAdd(-1)
  focusAddButton(button, true)
  expect(document.activeElement).not.toBe(wrapper)
})

it('focusAddButton_keyboardAndWrapperFocusable_focusesWrapper', () => {
  const { wrapper, button } = mountDisabledAdd(0)
  focusAddButton(button, true)
  expect(document.activeElement).toBe(wrapper)
})

it('focusAddButton_mouse_doesNotFocusWrapper', () => {
  const { wrapper, button } = mountDisabledAdd(0)
  focusAddButton(button, false)
  expect(document.activeElement).not.toBe(wrapper)
})

it('focusAfterRemove_middleRow_focusesRowThatTookItsPlace', () => {
  expect(focusAfterRemove(1, 3)).toEqual({ kind: 'head', index: 1 })
})

it('focusAfterRemove_lastRow_focusesPreviousRow', () => {
  expect(focusAfterRemove(2, 3)).toEqual({ kind: 'head', index: 1 })
})

it('focusAfterRemove_onlyRow_focusesAddButton', () => {
  expect(focusAfterRemove(0, 1)).toEqual({ kind: 'add' })
})

it('focusAfterMove_pointsAtNewIndexKeepingDirection', () => {
  expect(focusAfterMove(2, -1)).toEqual({ kind: 'move', index: 1, dir: -1 })
})
