// 이슈 템플릿 추가·고치기 창의 Enter 제출(WP-3427) — 이름 칸 Enter 가 「저장」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { httpError } from '@/test/httpError'
import { renderScreen } from '@/test/renderScreen'

import { IssueTemplateEditDialog } from './IssueTemplateEditDialog'

const PAYLOAD = { typeId: 3, name: '기능 결함', body: '', defaultPriority: null, isDefault: false, labelIds: [] }

/** 추가 창을 열고 이름을 채운다 — onSave 는 저장 요청 대신이다. */
function setup(onSave = vi.fn().mockResolvedValue(undefined)) {
  const onClose = vi.fn()
  renderScreen(
    <IssueTemplateEditDialog
      target={{ mode: 'create', typeId: 3 }}
      types={[{ id: 3, projectId: 1, name: 'BUG', colorToken: 'red', icon: 'Bug', isSystem: true, position: 0, createdAt: '', updatedAt: '', templateCount: 0 }]}
      labels={[]}
      canSetDefault
      onSave={onSave}
      onClose={onClose}
    />,
  )
  const name = screen.getByLabelText('이름')
  fireEvent.change(name, { target: { value: '기능 결함' } })
  return { onSave, onClose, name }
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
