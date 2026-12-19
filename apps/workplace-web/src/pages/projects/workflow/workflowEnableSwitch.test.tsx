import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { WorkflowEnableSwitch } from './WorkflowEnableSwitch'

/** 관리자 분기를 그리는 공통 준비 — 필요한 props 만 덮어쓴다 */
function setup(over: Partial<Parameters<typeof WorkflowEnableSwitch>[0]> = {}) {
  const onChange = vi.fn()
  const props = {
    canManage: true, hasPublishedVersion: false, enabled: false, activeRuns: 0,
    runsLoadError: false, onRetryRuns: vi.fn(), busy: false, onChange, ...over,
  }
  const view = renderWithProviders(<WorkflowEnableSwitch {...props} />)
  return { onChange, props, view }
}

// WP-3041: 390px 폭에서 상태 문구가 글자 중간에서 끊기지 않도록 한 줄로 둔다
it('상태 문구는 한 줄로 둔다(WP-3041)', () => {
  const { props, view } = setup()
  // 상태 문구는 줄바꿈 없는 스위치 묶음 안에 있어 한 줄로 남는다
  expect(screen.getByText('사용 안 함').closest('[data-testid="workflow-enable-switch-group"]')!.className).toContain('whitespace-nowrap')
  view.rerender(<WorkflowEnableSwitch {...props} enabled />)
  expect(screen.getByText('사용 중').closest('[data-testid="workflow-enable-switch-group"]')!.className).toContain('whitespace-nowrap')
})

// WP-3041: 안내 문구는 어절 단위로만 끊는다(wrap-anywhere 는 최소 폭을 글자 하나로 만들어 다시 글자 중간에서 끊긴다). 게시 버전이 있으면 안내 자체가 없다
it('안내 문구는 어절 단위로 끊는다(WP-3041)', () => {
  const { view, props } = setup()
  const hint = screen.getByText('게시하면 켤 수 있습니다')
  expect(hint.className).toContain('break-keep')
  expect(hint.className).not.toContain('wrap-anywhere')
  // 좁으면 안내 문구가 통째로 다음 줄로 내려가게 label 이 줄을 바꾼다
  expect(hint.closest('label')!.className).toContain('flex-wrap')
  view.rerender(<WorkflowEnableSwitch {...props} hasPublishedVersion />)
  expect(screen.queryByText('게시하면 켤 수 있습니다')).toBeNull()
})

// WP-3041 리뷰 후속: 스위치와 상태 문구는 줄바꿈 없는 한 묶음이라 label 이 줄어도 둘이 갈라지지 않고, 안내 문구만 묶음 밖에서 내려간다
it('스위치와 상태 문구는 줄바꿈 없는 묶음에 함께 있다(WP-3041)', () => {
  setup()
  const group = screen.getByTestId('workflow-enable-switch-group')
  expect(group).toContainElement(screen.getByRole('switch', { name: '워크플로우 사용' }))
  expect(group).toContainElement(screen.getByText('사용 안 함'))
  expect(group).not.toContainElement(screen.getByText('게시하면 켤 수 있습니다'))
})

// 문구를 감싼 span 이 label 클릭 전달을 막지 않는다
it('상태 문구를 누르면 스위치가 켜진다', async () => {
  const user = userEvent.setup()
  const { onChange } = setup({ hasPublishedVersion: true })
  await user.click(screen.getByText('사용 안 함'))
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(onChange).toHaveBeenCalledWith(true)
})

// WP-3041: 읽기 전용 배지도 같은 머리줄에 있어 「사용 안 함」이 끊기지 않게 한 줄로 둔다
it('읽기 전용 배지도 한 줄로 둔다(WP-3041)', () => {
  setup({ canManage: false })
  expect(screen.getByText('사용 안 함').className).toContain('whitespace-nowrap')
})
