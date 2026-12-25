// ResultStatus 컴포넌트 테스트(WP-1943) — 키가 바뀐 뒤에만, 준비되면 채우는 live region. 같은 키의 갱신은 소리 없이 맞춘다(WP-3395).
import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { nextFrames } from '@/test/nextFrames'
import { recordAnnouncements } from '@/test/recordAnnouncements'

import { ResultStatus } from './ResultStatus'

type Props = { conditionKey: string; ready: boolean; text: string; firstFill?: 'announce' | 'hold' | 'quiet' }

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

  /** a → b 로 키를 바꿔 '연락처 1명' 까지 알린 상태. */
  async function announceB() {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
    return { update }
  }
  const live = () => el().getAttribute('aria-live')
  /** b 에서 '연락처 5명' 으로 소리 없이 맞춘 상태. */
  async function quietB() {
    const { update } = await announceB()
    update({ conditionKey: 'b', ready: true, text: '연락처 5명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 5명'))
    expect(live()).toBe('off')
    return { update }
  }

  it('같은 키에서 문구가 달라지면 소리 없이 맞춘다(WP-3395)', async () => {
    const { update } = await announceB()
    const { records, stop } = recordAnnouncements(el())
    update({ conditionKey: 'b', ready: true, text: '연락처 5명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 5명'))
    expect(records).toEqual([['연락처 5명', 'off']])
    stop()
  })

  it('조용히 맞춘 뒤 키가 바뀌면 polite 로 다시 읽는다', async () => {
    const { update } = await quietB()
    update({ conditionKey: 'c', ready: true, text: '연락처 5명' })
    expect(el().textContent).toBe('')
    expect(live()).toBe('polite')
    await waitFor(() => expect(el().textContent).toBe('연락처 5명'))
    expect(live()).toBe('polite')
  })

  it('조용히 맞춘 뒤 다른 키가 채워지기 전에 돌아와도 polite 로 다시 읽는다', async () => {
    const { update } = await quietB()
    update({ conditionKey: 'c', ready: false, text: '연락처 9명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 5명' })
    expect(el().textContent).toBe('')
    expect(live()).toBe('polite')
    await waitFor(() => expect(el().textContent).toBe('연락처 5명'))
    expect(live()).toBe('polite')
  })

  it('다시 받는 동안(ready 거짓)은 옛 문구를 두고 끝나면 맞춘다', async () => {
    const { update } = await announceB()
    update({ conditionKey: 'b', ready: false, text: '연락처 9명' })
    await nextFrames()
    expect(el().textContent).toBe('연락처 1명')
    update({ conditionKey: 'b', ready: true, text: '연락처 2명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 2명'))
    expect(live()).toBe('off')
  })

  it('문구가 그대로면 낭독 설정도 그대로다', async () => {
    const { update } = await announceB()
    update({ conditionKey: 'b', ready: false, text: '연락처 1명' })
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await nextFrames()
    expect(el().textContent).toBe('연락처 1명')
    expect(live()).toBe('polite')
  })

  it('알린 뒤 같은 키에서 문구가 비면 비우고, 돌아오면 소리 없이 채운다', async () => {
    const { update } = await announceB()
    update({ conditionKey: 'b', ready: true, text: '' })
    await waitFor(() => expect(el().textContent).toBe(''))
    expect(live()).toBe('off')
    update({ conditionKey: 'b', ready: true, text: '연락처 1명' })
    await waitFor(() => expect(el().textContent).toBe('연락처 1명'))
    expect(live()).toBe('off')
  })

  it('hold 는 첫 안내만 미루고, 알린 뒤의 갱신은 막지 않는다(WP-3417)', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '메일 3건' })
    update({ conditionKey: 'b', ready: true, text: '메일 2건', firstFill: 'hold' })
    await nextFrames()
    expect(el().textContent).toBe('')
    update({ conditionKey: 'b', ready: true, text: '메일 5건' })
    await waitFor(() => expect(el().textContent).toBe('메일 5건'))
    expect(live()).toBe('polite')
    update({ conditionKey: 'b', ready: true, text: '메일이 없습니다.', firstFill: 'hold' })
    await waitFor(() => expect(el().textContent).toBe('메일이 없습니다.'))
    expect(live()).toBe('off')
  })

  it('quiet 는 첫 안내를 소리 없이 채우고, 키가 바뀌면 다시 읽는다(WP-3417)', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '메일 3건' })
    update({ conditionKey: 'b', ready: true, text: '메일이 없습니다.', firstFill: 'quiet' })
    await waitFor(() => expect(el().textContent).toBe('메일이 없습니다.'))
    expect(live()).toBe('off')
    update({ conditionKey: 'c', ready: true, text: '메일 1건' })
    await waitFor(() => expect(el().textContent).toBe('메일 1건'))
    expect(live()).toBe('polite')
  })

  it('첫 키는 문구가 달라져도 읽지 않는다', async () => {
    const { update } = setup({ conditionKey: 'a', ready: true, text: '연락처 3명' })
    update({ conditionKey: 'a', ready: true, text: '연락처 5명' })
    await nextFrames()
    expect(el().textContent).toBe('')
    expect(live()).toBe('polite')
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
