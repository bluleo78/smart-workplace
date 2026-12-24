// 이슈 템플릿 추가·고치기 창의 Enter 제출(WP-3427) — 이름 칸 Enter 가 「저장」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { createGate, expectBusyButton, expectReadyButton, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { httpError } from '@/test/httpError'
import { renderScreen } from '@/test/renderScreen'

import type { LabelResponse } from '../../../types/label'
import { IssueTemplateEditDialog } from './IssueTemplateEditDialog'

const PAYLOAD = { typeId: 3, name: '기능 결함', body: '', defaultPriority: null, isDefault: false, labelIds: [] }

/** 추가 창을 열고 이름을 채운다 — onSave 는 저장 요청 대신이다. */
function setup(onSave = vi.fn().mockResolvedValue(undefined)) {
  const onClose = vi.fn()
  const { user, unmount } = renderScreen(
    <IssueTemplateEditDialog
      target={{ mode: 'create', typeId: 3 }}
      types={[{ id: 3, projectId: 1, name: 'BUG', colorToken: 'red', icon: 'Bug', isSystem: true, position: 0, createdAt: '', updatedAt: '', templateCount: 0 }]}
      labels={[{ id: 5, name: '화면', colorToken: 'BLUE' } as LabelResponse]}
      canSetDefault
      onSave={onSave}
      onClose={onClose}
    />,
  )
  const name = screen.getByLabelText('이름')
  fireEvent.change(name, { target: { value: '기능 결함' } })
  return { onSave, onClose, name, user, unmount }
}

test('이름 칸 Enter → 단추와 같은 값으로 한 번 저장한다', async () => {
  const { onSave, onClose, name } = setup()
  pressEnter(name)
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(onSave.mock.calls).toEqual([[PAYLOAD]])
})

test('같은 틱 Enter 두 번 → 한 번만 저장한다', async () => {
  const { onSave, name } = setup()
  pressEnterTwiceSameTick(name)
  await settle()
  expect(onSave).toHaveBeenCalledTimes(1)
})

test('빈 이름·한글 확정 Enter·본문 칸 Enter 는 저장하지 않는다', async () => {
  const { onSave, name } = setup()
  fireEvent.compositionStart(name)
  fireEvent.keyDown(name, { key: 'Enter', isComposing: true, keyCode: 229 })
  pressEnter(screen.getByLabelText(/본문 \(마크다운\)/))
  fireEvent.change(name, { target: { value: '  ' } })
  pressEnter(name)
  await settle()
  expect(onSave).not.toHaveBeenCalled()
})

test('4xx 로 실패하면 Enter 로 다시 저장한다', async () => {
  const { onSave, name } = setup(vi.fn().mockRejectedValueOnce(httpError(409, { message: '저장 거절' })).mockResolvedValue(undefined))
  pressEnter(name)
  expect(await screen.findByRole('alert')).toHaveTextContent('저장 거절')
  pressEnter(name)
  await waitFor(() => expect(onSave.mock.calls).toEqual([[PAYLOAD], [PAYLOAD]]))
})

test('저장하는 동안 칸·선택·라벨을 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
  const gate = createGate()
  const { user, name } = setup(vi.fn(async () => { await gate.opened; throw httpError(409, { message: '저장 거절' }) }))
  const save = screen.getByRole('button', { name: '저장' })
  await user.click(save)
  expectBusyButton(save)
  expect(name).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/본문 \(마크다운\)/)).toHaveAttribute('readonly')
  expect(screen.getByLabelText('기본 우선순위')).toHaveAttribute('aria-disabled', 'true')
  const label = screen.getByRole('button', { name: /화면/ })
  await user.click(label)
  expect(label).toHaveAttribute('aria-pressed', 'false')
  const isDefault = screen.getByLabelText('이 유형의 기본 템플릿')
  await user.click(isDefault)
  expect(isDefault).not.toBeChecked()
  save.focus()
  gate.release()
  expect(await screen.findByRole('alert')).toHaveTextContent('저장 거절')
  expectReadyButton(save)
  expect(save).toHaveFocus()
  await user.click(label)
  expect(label).toHaveAttribute('aria-pressed', 'true')
})

test('저장 중 창이 사라졌으면 저장이 끝나도 닫기를 부르지 않는다 — 그사이 연 창을 닫지 않게', async () => {
  const gate = createGate()
  const { user, onSave, onClose, unmount } = setup(vi.fn(() => gate.opened))
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledTimes(1)
  unmount()
  gate.release()
  await act(async () => { await settle() })
  expect(onClose).not.toHaveBeenCalled()
})
