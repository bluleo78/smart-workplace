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

  // 리뷰 후속(PR #2587) — 안내는 오류가 아니라 알림이다(WP-2675 리뷰 글 지적 1).
  test('상한 안내는 알림이라 입력 칸을 오류로 만들지 않고(aria-invalid 없음) 안내만 가리킨다', async () => {
    const { user } = renderLimited({ maxLength: 5, limitNotice: true })
    const input = screen.getByTestId('rename-dialog-input')
    expect(input).toBeValid()
    await user.click(input)
    await user.paste('12345')
    const status = await screen.findByRole('status')
    expect(input).toHaveAttribute('aria-describedby', status.id)
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).toBeValid()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('상한 안내는 오류색(text-destructive)이 아니라 흐린 글자로 그려진다', async () => {
    const { user } = renderLimited({ maxLength: 5, limitNotice: true })
    await user.click(screen.getByTestId('rename-dialog-input'))
    await user.paste('12345')
    const status = await screen.findByRole('status')
    expect(status).toHaveClass('text-muted-foreground')
    expect(status).not.toHaveClass('text-destructive')
  })
})
