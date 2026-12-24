// 드라이브 폴더 이름 창 — 닫히는 동안에도 열었을 때의 제목·설명·확인 단추 문구가 남는다(WP-3437).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'

import { keepClosingDialogContent } from '@/test/dialogSubmit'
import { renderWithProviders } from '@/test/renderWithProviders'

import { DriveFolderNameDialog, type DriveFolderNameDialogHandle } from './DriveFolderNameDialog'

const CREATE = ['새 폴더', '새 폴더 이름을 입력하세요', '만들기'] as const
const RENAME = ['폴더 이름 변경', '폴더의 새 이름을 입력하세요', '이름 변경'] as const

beforeEach(() => keepClosingDialogContent())

/** 창을 띄워 두고 핸들로 여는 함수와 요청 함수를 돌려준다. */
function setup() {
  const ref = createRef<DriveFolderNameDialogHandle>()
  const submit = vi.fn().mockResolvedValue(undefined)
  const user = userEvent.setup()
  renderWithProviders(<DriveFolderNameDialog ref={ref} submit={submit} onDone={() => {}} />)
  const open = (mode: 'create' | 'rename', input?: string) =>
    act(() => ref.current!.open({ mode, folderId: mode === 'rename' ? 1 : undefined }, input))
  return { user, submit, open }
}

/** 창이 닫히는 중(DOM 에 남은 채 closed)이 될 때까지 기다린다. */
async function waitClosing() {
  await waitFor(() => expect(screen.getByRole('dialog', { hidden: true })).toHaveAttribute('data-state', 'closed'))
}

/** 창의 제목·설명·확인 단추 문구가 이 종류의 것인지. */
function expectTexts(title: string, description: string, confirm: string) {
  const dialog = screen.getByRole('dialog', { hidden: true })
  expect(within(dialog).getByRole('heading', { hidden: true })).toHaveTextContent(title)
  expect(within(dialog).getByText(description)).toBeInTheDocument()
  expect(screen.getByTestId('folder-name-confirm')).toHaveTextContent(confirm)
}

test('새 폴더 — 취소로 닫히는 동안 제목·설명·단추가 그대로다', async () => {
  const { user, open } = setup()
  open('create')
  await user.click(screen.getByTestId('folder-name-cancel'))
  await waitClosing()
  expectTexts(...CREATE)
})

test('새 폴더 — Esc 로 닫히는 동안에도 그대로다', async () => {
  const { user, open } = setup()
  open('create')
  await user.keyboard('{Escape}')
  await waitClosing()
  expectTexts(...CREATE)
})

test('새 폴더 — 만들기에 성공해 닫히는 동안에도 그대로고, 또 눌러도 요청은 하나다', async () => {
  const { user, submit, open } = setup()
  open('create')
  fireEvent.change(screen.getByTestId('folder-name-input'), { target: { value: '자료' } })
  await user.click(screen.getByTestId('folder-name-confirm'))
  await waitClosing()
  expectTexts(...CREATE)
  fireEvent.click(screen.getByTestId('folder-name-confirm'))
  expect(submit).toHaveBeenCalledTimes(1)
  // 입력도 비워져 요청 수만으로는 창 닫힘 가드를 가리지 못한다 — 가드가 없으면 닫히는 창에 빈 이름 오류가 뜬다.
  expect(screen.queryByText('폴더 이름을 입력해 주세요.')).not.toBeInTheDocument()
})

test('이름 변경 — 취소로 닫히는 동안 그대로다', async () => {
  const { user, open } = setup()
  open('rename', '기존 폴더')
  await user.click(screen.getByTestId('folder-name-cancel'))
  await waitClosing()
  expectTexts(...RENAME)
})

test('이름 변경을 닫고 새 폴더를 열면 새 폴더 문구다', async () => {
  const { user, open } = setup()
  open('rename', '기존 폴더')
  await user.click(screen.getByTestId('folder-name-cancel'))
  await waitClosing()
  open('create')
  expectTexts(...CREATE)
})
