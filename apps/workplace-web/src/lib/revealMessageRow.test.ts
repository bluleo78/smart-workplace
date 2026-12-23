// @vitest-environment jsdom
// 메시지 행으로 옮기기(WP-3282) — 창이 켜진 목록이면 주변을 펼친 뒤 바로, 아니면 부드럽게 옮기는 분기를 본다.
import { afterEach, describe, expect, test, vi } from 'vitest'

import { MESSAGE_ROW_REVEAL_EVENT, type MessageRowRevealDetail } from '@/lib/messageRowWindow'

import { revealMessageById, revealMessageRow } from './revealMessageRow'

/** 메시지 7 의 행 하나. */
function makeRow() {
  const row = document.createElement('div')
  row.dataset.messageId = '7'
  row.dataset.testid = 'message-7'
  document.body.append(row)
  const scroll = vi.fn()
  row.scrollIntoView = scroll
  return { row, scroll }
}

describe('revealMessageRow', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  // 펼친 행도 창에 먼저 알린다 — 부드럽게 가면 그동안 위쪽 접힌 행이 펼쳐지며 목표가 어긋나 대상이 화면 밖에 남는다.
  test('창이 받으면 펼친 뒤(onReady)에 바로 옮긴다', () => {
    const { row, scroll } = makeRow()
    let detail: MessageRowRevealDetail | undefined
    document.body.addEventListener(
      MESSAGE_ROW_REVEAL_EVENT,
      (e) => {
        e.preventDefault()
        detail = (e as CustomEvent<MessageRowRevealDetail>).detail
      },
      { once: true },
    )
    revealMessageRow(row)
    expect(detail?.messageId).toBe(7)
    expect(scroll).not.toHaveBeenCalled()
    detail?.onReady()
    expect(scroll.mock.calls).toEqual([[{ block: 'center', behavior: 'auto' }]])
  })

  test('받는 쪽이 없으면 부드럽게 옮긴다', () => {
    const { row, scroll } = makeRow()
    revealMessageRow(row)
    expect(scroll.mock.calls).toEqual([[{ block: 'center', behavior: 'smooth' }]])
  })

  test('메시지 id 로 그 행을 찾아 옮기고, 없으면 아무것도 하지 않는다', () => {
    const { scroll } = makeRow()
    revealMessageById(8)
    expect(scroll).not.toHaveBeenCalled()
    revealMessageById(7)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
