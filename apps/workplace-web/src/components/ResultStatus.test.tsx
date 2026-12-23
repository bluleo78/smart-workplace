// ResultStatus 컴포넌트 테스트(WP-1943) — 키가 바뀐 뒤에만, 준비되면 한 번 채우는 live region.
import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { nextFrames } from '@/test/nextFrames'

import { ResultStatus } from './ResultStatus'

type Props = { conditionKey: string; ready: boolean; text: string }

/** 테스트 id `rs` 로 렌더하고 props 를 바꾸는 rerender 도우미를 돌려준다. */
function setup(initial: Props) {
  const view = render(<ResultStatus {...initial} testId="rs" />)
  return { update: (p: Props) => view.rerender(<ResultStatus {...p} testId="rs" />) }
}
const el = () => screen.getByTestId('rs')

describe('ResultStatus', () => {
  it('첫 키는 ready 여도 읽지 않는다', async () => {
    setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    await nextFrames()
    expect(el().textContent).toBe('')
    expect(el().getAttribute('role')).toBe('status')
    expect(el().getAttribute('aria-live')).toBe('polite')
    expect(el().getAttribute('aria-atomic')).toBe('true')
    expect(el().className).toContain('sr-only')
    // WP-1862 관례 — 스크롤·레이아웃에 영향 주지 않게 고정 위치(WP-1943 리뷰 후속).
    expect(el().className).toContain('fixed')
    expect(el().className).toContain('top-0')
    expect(el().className).toContain('left-0')
  })

  it('announceInitial 이면 첫 키도 비운 채 그린 뒤 채운다(WP-3295)', async () => {
    render(<ResultStatus conditionKey="a" ready text="결과 없음" testId="rs" announceInitial />)
    expect(el().textContent).toBe('')
    await waitFor(() => expect(el().textContent).toBe('결과 없음'))
  })

  it('키가 바뀌고 준비되면 채운다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
  })

  it('같은 문구라도 키가 바뀌면 비웠다가 다시 채운다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
    update({ conditionKey: 'c', ready: true, text: '연락처 1명' })
    expect(el().textContent).toBe('')
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
  })

  it('채우는 타이머와 같은 렌더에서 키가 바뀌어도(같은 문구) 다시 채운다(WP-2516)', async () => {
    vi.useFakeTimers()
    try {
      const { update } = setup({ conditionKey: 'a', ready: true, text: '옮길 위치 2개' })
      update({ conditionKey: 'b', ready: true, text: '옮길 위치 2개' })
      // 타이머 콜백(채우기)과 다음 키 입력이 한 번에 처리되는 경우 — 빠르게 이어 친 검색어.
      act(() => {
        vi.runOnlyPendingTimers()
        update({ conditionKey: 'c', ready: true, text: '옮길 위치 2개' })
      })
      act(() => {
        vi.runOnlyPendingTimers()
      })
      expect(el().textContent).toBe('옮길 위치 2개')
    } finally {
      vi.useRealTimers()
    }
  })

  it('ready 가 거짓이면 채우지 않는다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: false, text: '연락처 9명' })
    await nextFrames()
    expect(el().textContent).toBe('')
    update({ conditionKey: 'b', ready: true, text: '연락처 2명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 2명'))
  })

  it('같은 키의 재조회로는 바꾸지 않는다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
    update({ conditionKey: 'b', ready: true, text: '연락처 5명' })
    await nextFrames()
    expect(el().textContent).toBe('연락처 1명')
  })

  it('앞서 알린 키로 돌아와도 새로 채운다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
    update({ conditionKey: 'c', ready: false, text: '연락처 9명' })
    update({ conditionKey: 'b', ready: false, text: '연락처 1명' })
    expect(el().textContent).toBe('')
    await nextFrames()
    expect(el().textContent).toBe('')
    update({ conditionKey: 'b', ready: true, text: '연락처 4명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 4명'))
  })
})
