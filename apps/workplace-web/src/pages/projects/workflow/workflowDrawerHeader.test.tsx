// 워크플로우 서랍 머리(이름 ✎·저장/취소·⋯ 삭제 메뉴, WP-2180) — 이름 바꾸기 저장·취소·실패, 삭제 메뉴, 읽기 전용.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WorkflowDrawerHeader } from './WorkflowDrawerHeader'

function setup(props: Partial<Parameters<typeof WorkflowDrawerHeader>[0]> = {}) {
  const onRename = vi.fn().mockResolvedValue(undefined)
  const onDelete = vi.fn()
  renderWithProviders(<WorkflowDrawerHeader name="이슈 흐름" readOnly={false} onRename={onRename} onDelete={onDelete} {...props} />)
  return { onRename, onDelete }
}

it('showsNameAndButtons', () => {
  setup()
  expect(screen.getByRole('heading', { level: 3, name: '이슈 흐름' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '이름 바꾸기' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '워크플로우 메뉴' })).toBeInTheDocument()
})

it('rename_save_callsOnRenameTrimmedAndReturnsFocus', async () => {
  const { onRename } = setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  const input = screen.getByRole('textbox')
  expect(input).toHaveValue('이슈 흐름')
  fireEvent.change(input, { target: { value: '  새 이름  ' } })
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onRename).toHaveBeenCalledTimes(1)
  expect(onRename).toHaveBeenCalledWith('새 이름')
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  expect(screen.getByRole('button', { name: '이름 바꾸기' })).toHaveFocus()
})

it('rename_enterSaves', async () => {
  const { onRename } = setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '다른' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(onRename).toHaveBeenCalledWith('다른'))
})

it('rename_blankOrSame_disablesSave', async () => {
  setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '바뀜' } })
  expect(screen.getByRole('button', { name: '저장' })).toBeEnabled()
})

it('rename_escape_cancelsWithoutCallingOnRename', async () => {
  const { onRename } = setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '바뀜' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(onRename).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByRole('button', { name: '이름 바꾸기' })).toHaveFocus()
})

it('rename_cancelButton_cancels', async () => {
  const { onRename } = setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  await userEvent.click(screen.getByRole('button', { name: '취소' }))
  expect(onRename).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('rename_reject_showsMessageAndKeepsEditing', async () => {
  const onRename = vi.fn().mockRejectedValue(new Error('같은 이름의 워크플로우가 있습니다.'))
  setup({ onRename })
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '겹침' } })
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('같은 이름의 워크플로우가 있습니다.')).toHaveClass('text-destructive')
  // 저장 중 잠겼던 입력이 초점을 되찾고, 오류가 입력의 설명으로 이어진다(WP-3326 리뷰 후속)
  const input = screen.getByRole('textbox')
  await waitFor(() => expect(input).toHaveFocus())
  expect(input).toHaveAccessibleDescription('같은 이름의 워크플로우가 있습니다.')
})

// 저장을 기다리는 사이 다른 칸으로 옮겨 갔으면 실패해도 초점을 빼앗지 않는다(WP-3326 리뷰 후속)
it('rename_reject_afterMovingElsewhere_keepsFocusThere', async () => {
  let fail: (error: Error) => void = () => {}
  const onRename = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
  setup({ onRename })
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '겹침' } })
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  const elsewhere = screen.getByRole('button', { name: '워크플로우 메뉴' })
  act(() => { elsewhere.focus() })
  await act(async () => { fail(new Error('같은 이름의 워크플로우가 있습니다.')) })
  expect(screen.getByText('같은 이름의 워크플로우가 있습니다.')).toBeInTheDocument()
  expect(elsewhere).toHaveFocus()
})

// macOS Chrome 은 한글 조합 확정 뒤 조합 아닌 Enter 를 한 번 더 보낸다 — 쓰다 만 이름이 저장되지 않는다(WP-3326 리뷰 후속)
it('rename_imeTrailingEnter_doesNotSave_nextEnterSaves', async () => {
  const { onRename } = setup()
  await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '쓰다 만' } })
  fireImeTrailingEnter(input, '만')
  expect(onRename).not.toHaveBeenCalled()
  fireEnterAfterImeWindow(input)
  await waitFor(() => expect(onRename).toHaveBeenCalledWith('쓰다 만'))
})

it('menu_delete_callsOnDelete', async () => {
  const { onDelete } = setup()
  await userEvent.click(screen.getByRole('button', { name: '워크플로우 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '워크플로우 삭제' }))
  expect(onDelete).toHaveBeenCalledTimes(1)
})

it('readOnly_disablesRenameAndMenu', () => {
  setup({ readOnly: true })
  expect(screen.getByRole('button', { name: '이름 바꾸기' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '워크플로우 메뉴' })).toBeDisabled()
})
