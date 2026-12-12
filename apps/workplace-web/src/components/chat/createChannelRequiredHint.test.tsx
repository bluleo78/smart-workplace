// @vitest-environment jsdom
// 채널 만들기 이름 필수 안내(WP-2772) — 이름이 비어 「만들기」가 비활성일 때 사유를 보이는 문구로 알리고
// 이름 칸·단추에 aria-describedby 로 잇는다(WCAG 3.3.1·4.1.2).
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { CreateChannelModal } from './CreateChannelModal'

/** 값만 채우므로 user.type 대신 change 로 넣는다. */
function setValue(value: string) {
  fireEvent.change(screen.getByTestId('create-channel-name'), { target: { value } })
}

async function openModal() {
  renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat', handlers: [] })
  await screen.findByTestId('create-channel-modal')
}

describe('채널 만들기 — 이름 필수 안내', () => {
  test('빈 이름이면 안내가 보이고 입력·단추가 그 안내를 aria-describedby 로 가리킨다', async () => {
    await openModal()
    const hint = screen.getByTestId('create-channel-name-required')
    expect(hint).toHaveTextContent('이름을 입력하세요')
    const input = screen.getByTestId('create-channel-name')
    expect(input).toHaveAttribute('aria-required', 'true')
    expect(input.getAttribute('aria-describedby')).toContain(hint.id)
    expect(input).not.toHaveAttribute('aria-invalid', 'true')
    const submit = screen.getByTestId('create-channel-submit')
    expect(submit).toBeDisabled()
    expect(submit).toHaveAttribute('aria-describedby', hint.id)
  })

  test('공백만·제로폭만 입력해도 안내가 유지된다', async () => {
    await openModal()
    setValue('   ')
    expect(screen.getByTestId('create-channel-name-required')).toBeInTheDocument()
    setValue('\u200B\u2800')
    expect(screen.getByTestId('create-channel-name-required')).toBeInTheDocument()
  })

  test('이름을 입력하면 안내와 describedby 가 사라지고 만들기가 활성이다', async () => {
    await openModal()
    setValue('마케팅')
    expect(screen.queryByTestId('create-channel-name-required')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-channel-name')).not.toHaveAttribute('aria-describedby')
    const submit = screen.getByTestId('create-channel-submit')
    expect(submit).not.toHaveAttribute('aria-describedby')
    expect(submit).toBeEnabled()
  })

  test('85자면 필수 안내는 없고 길이 안내 id 만 describedby 에 있다', async () => {
    await openModal()
    setValue('가'.repeat(85))
    expect(screen.queryByTestId('create-channel-name-required')).not.toBeInTheDocument()
    const limit = screen.getByTestId('create-channel-name-limit-error')
    expect(screen.getByTestId('create-channel-name').getAttribute('aria-describedby')).toBe(limit.id)
  })
})
