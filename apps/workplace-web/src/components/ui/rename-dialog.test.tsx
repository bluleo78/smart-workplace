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

  test('(WP-2674) 실패 안내가 뜨면 입력 칸이 그 안내를 aria-describedby 로 가리키고, 고치면 연결이 사라진다', async () => {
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
    const input = screen.getByTestId('rename-dialog-input')
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(input).toBeValid()
    await user.click(await screen.findByRole('button', { name: '확인' }))
    const alert = await screen.findByRole('alert')
    expect(input).toHaveAccessibleDescription('이미 같은 이름이 있습니다.')
    expect(input).toHaveAttribute('aria-describedby', alert.id)
    expect(input).toBeInvalid()
    // 고치면 연결이 사라진다
    await user.type(input, 'X')
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(input).toBeValid()
  })
})

describe('RenameDialog 접근 이름 (WP-2673)', () => {
  // 입력 칸은 제목과 별개로 항상 접근 이름을 가진다 — 이름 없는 textbox 는 스크린리더가 "편집 가능" 으로만 읽는다.
  test('입력 칸 접근 이름 기본값은 "이름" 이고 대화상자 설명은 안내 문장이다', async () => {
    renderScreen(
      <RenameDialog open title="이름 변경" initialValue="기존" onConfirm={() => {}} onClose={() => {}} />,
    )
    expect(await screen.findByRole('textbox', { name: '이름' })).toBe(screen.getByTestId('rename-dialog-input'))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('새 이름을 입력하세요')
  })

  test('title 이 비어 있어도 입력 칸 이름은 "이름" 이다', async () => {
    renderScreen(<RenameDialog open title="" initialValue="기존" onConfirm={() => {}} onClose={() => {}} />)
    expect(await screen.findByRole('textbox', { name: '이름' })).toBe(screen.getByTestId('rename-dialog-input'))
  })

  test('inputLabel·description prop 을 주면 그 문구를 쓴다', async () => {
    renderScreen(
      <RenameDialog
        open
        title="파일 이름 변경"
        initialValue="a.txt"
        inputLabel="파일 이름"
        description="파일의 새 이름을 입력하세요"
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByRole('textbox', { name: '파일 이름' })).toBe(screen.getByTestId('rename-dialog-input'))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('파일의 새 이름을 입력하세요')
  })
})
