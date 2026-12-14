// IconHint 판정 — 터치 팝오버가 label(또는 srLabel, WP-2836)을 이름으로 가진 대화상자로 열리는지(WP-2075).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { IconHint } from '@/components/overlay/IconHint'

// 포인터 종류를 테스트마다 바꾼다.
const coarse = vi.hoisted(() => ({ value: true }))
vi.mock('@/hooks/useIsCoarsePointer', () => ({ useIsCoarsePointer: () => coarse.value }))

describe('IconHint', () => {
  beforeEach(() => {
    coarse.value = true
  })

  it('터치에서 누르면 이름이 label 인 대화상자로 열린다', async () => {
    render(
      <IconHint label="연결됨" detail={<span>3분 전</span>} data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    await userEvent.click(screen.getByTestId('hint'))
    // detail 은 이름에 섞이지 않는다.
    expect(screen.getByRole('dialog', { name: '연결됨' })).toHaveAccessibleName('연결됨')
  })

  it('srLabel 을 주면 터치 팝오버 대화상자 이름은 그것이고 label 은 본문으로 보인다 (WP-2836)', async () => {
    // 긴 설명을 label 로 줄 때 — 대화상자 이름이 짧은 이름이라 설명이 이름으로 한 번 더 읽히지 않는다.
    render(
      <IconHint label="이 실행 환경에는 metrics-server 가 없어요" srLabel="사용량을 잴 수 없는 이유" data-testid="hint">
        <svg role="img" aria-label="사용량을 잴 수 없는 이유" />
      </IconHint>,
    )
    await userEvent.click(screen.getByTestId('hint'))
    const dialog = screen.getByRole('dialog', { name: '사용량을 잴 수 없는 이유' })
    expect(dialog).toHaveTextContent('이 실행 환경에는 metrics-server 가 없어요')
  })

  it('정밀 포인터에서는 눌러도 팝오버 대화상자가 아니라 포커스 받는 툴팁 트리거다', async () => {
    coarse.value = false
    render(
      <IconHint label="연결됨" data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    const trigger = screen.getByTestId('hint')
    // 팝오버는 눌러야 열리므로 눌러 본다 — 터치 분기로 잘못 가면 여기서 대화상자가 뜬다.
    await userEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    // 툴팁 분기는 키보드로 닿게 포커스 받는 span 이다.
    expect(trigger.tagName).toBe('SPAN')
    expect(trigger).toHaveAttribute('tabindex', '0')
  })

  it('정밀 포인터에서 srLabel 을 주면 포커스로 툴팁이 열려도 같은 짧은 이름을 설명으로 다시 내지 않는다 (WP-2836 리뷰 후속)', async () => {
    coarse.value = false
    render(
      <IconHint label="이 실행 환경에는 metrics-server 가 없어요" srLabel="사용량을 잴 수 없는 이유" data-testid="hint">
        <svg role="img" aria-label="사용량을 잴 수 없는 이유" />
      </IconHint>,
    )
    const trigger = screen.getByTestId('hint')
    await userEvent.tab()
    expect(trigger).toHaveFocus()
    // 툴팁이 열린 뒤에 봐야 빈 단언이 아니다(Radix 는 열렸을 때만 aria-describedby 를 준다).
    expect(await screen.findByRole('tooltip')).toHaveTextContent('사용량을 잴 수 없는 이유')
    expect(trigger).not.toHaveAttribute('aria-describedby')
  })

  it('정밀 포인터에서 srLabel 이 없으면 툴팁 설명을 그대로 둔다', async () => {
    coarse.value = false
    render(
      <IconHint label="연결됨" data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    await userEvent.tab()
    await screen.findByRole('tooltip')
    expect(screen.getByTestId('hint')).toHaveAccessibleDescription(/연결됨/)
  })
})
