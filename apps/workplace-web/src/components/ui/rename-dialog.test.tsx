// 이름 바꾸기 대화상자 — 실패 안내가 role=alert 로 읽히는지 본다(WP-1901).
import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { RenameDialog } from './rename-dialog'

describe('RenameDialog 실패 안내 (WP-1901)', () => {
  test('이름 바꾸기 실패 안내는 alert 로 읽히고, 값을 고치면 사라진다', async () => {
    const { user } = renderScreen(
      <RenameDialog
        open
        title="이름 변경"
        initialValue="기존"
        onConfirm={() => Promise.reject(new Error('중복'))}
        onClose={() => {}}
        extractError={() => '이미 같은 이름이 있습니다.'}
      />,
    )
    expect(screen.queryByRole('alert')).toBeNull()
    await user.click(await screen.findByRole('button', { name: '확인' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('이미 같은 이름이 있습니다.')
    expect(alert).toBe(screen.getByTestId('rename-dialog-error'))
    // 고치면 빈 alert 가 남지 않는다
    await user.type(screen.getByTestId('rename-dialog-input'), 'X')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('RenameDialog 길이 상한 안내 (WP-2675)', () => {
  const renderLimited = (props: { maxLength: number; limitNotice?: boolean }) =>
    renderScreen(
      <RenameDialog open title="초안" initialValue="" onConfirm={() => {}} onClose={() => {}} {...props} />,
    )

  test('상한에 닿으면 안내가 status 로 보이고 입력과 이어진다', async () => {
    const { user } = renderLimited({ maxLength: 5, limitNotice: true })
    const input = screen.getByTestId('rename-dialog-input')
    await user.click(input)
    await user.paste('12345')
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('최대 5자까지 입력할 수 있습니다.')
    expect(input).toHaveAttribute('aria-describedby', status.id)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('상한 아래면 안내 글이 비고 입력은 안내를 가리키지 않는다', async () => {
    const { user } = renderLimited({ maxLength: 5, limitNotice: true })
    const input = screen.getByTestId('rename-dialog-input')
    await user.click(input)
    await user.paste('1234')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(input).not.toHaveAttribute('aria-describedby')
  })

  test('서버 오류 뒤 입력이 상한이어도 alert 만 오류 문구이고 status 는 비어 있다', async () => {
    const { user } = renderScreen(
      <RenameDialog
        open
        title="초안"
        initialValue="12345"
        maxLength={5}
        limitNotice
        onConfirm={() => Promise.reject(new Error('x'))}
        onClose={() => {}}
        extractError={() => '실패했습니다.'}
      />,
    )
    await user.click(await screen.findByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('실패했습니다.')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  test('limitNotice 가 없으면 상한에 닿아도 안내가 없다', async () => {
    const { user } = renderLimited({ maxLength: 5 })
    await user.click(screen.getByTestId('rename-dialog-input'))
    await user.paste('12345')
    expect(screen.queryByRole('status')).toBeNull()
  })

  test('maxLength 200 이면 40자 넘게 붙여넣어도 잘리지 않는다', async () => {
    const { user } = renderLimited({ maxLength: 200 })
    const input = screen.getByTestId('rename-dialog-input')
    await user.click(input)
    await user.paste('가'.repeat(60))
    expect(input).toHaveValue('가'.repeat(60))
  })
})
