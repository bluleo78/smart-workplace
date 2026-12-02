// 스페이스 이름 바꾸기 창(WP-2271 리뷰 후속) — 닫았다 다시 열어도 지금 이름 전체가 선택된 채 열려야 한다.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { WikiRenameSpaceDialog } from './WikiRenameSpaceDialog'

// 저장 요청 흉내 — 테스트마다 mutateAsync 를 바꿔 끼운다(기본은 바로 끝남).
const renameMock = vi.hoisted(() => ({ mutateAsync: vi.fn(async () => {}) }))
vi.mock('../../hooks/queries/useWikiMutations', () => ({
  useRenameSpace: () => ({ mutateAsync: renameMock.mutateAsync, isPending: false }),
}))

beforeEach(() => {
  renameMock.mutateAsync = vi.fn(async () => {})
})

function Harness() {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button data-testid="reopen" onClick={() => setOpen(true)}>
        열기
      </button>
      <WikiRenameSpaceDialog open={open} onOpenChange={setOpen} spaceId={1} currentName="제품팀" />
    </>
  )
}

test('닫았다 다시 열면 입력이 지금 이름으로 돌아가고 전체가 선택돼 있다', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness />)
  const first = (await screen.findByTestId('wiki-rename-space-name')) as HTMLInputElement
  expect(first.value).toBe('제품팀')
  expect([first.selectionStart, first.selectionEnd]).toEqual([0, 3])

  // 입력을 고친 채 취소로 닫는다.
  await user.type(first, '추가')
  expect(first.value).toBe('제품팀추가')
  await user.click(screen.getByTestId('wiki-rename-space-cancel'))
  expect(screen.queryByTestId('wiki-rename-space-name')).toBeNull()

  // 다시 연다 — 값이 되돌려진 채로 전체 선택이어야 한다(선택 뒤 값이 바뀌면 선택이 풀린다).
  await user.click(screen.getByTestId('reopen'))
  const second = (await screen.findByTestId('wiki-rename-space-name')) as HTMLInputElement
  expect(second.value).toBe('제품팀')
  expect([second.selectionStart, second.selectionEnd]).toEqual([0, 3])
})

// WP-2271 리뷰 후속 — 저장 요청이 끝나기 전에 닫았다 다시 열어도 두 번째 요청을 보내지 않는다(진행 중 표시는 늘 마운트된 창이 가진다).
test('요청 중에 닫았다 다시 열고 저장해도 두 번째 요청이 나가지 않는다', async () => {
  const user = userEvent.setup()
  // 끝나지 않는 요청 — 첫 저장이 진행 중인 상태를 만든다
  renameMock.mutateAsync = vi.fn(() => new Promise<void>(() => {}))
  renderWithProviders(<Harness />)
  const first = (await screen.findByTestId('wiki-rename-space-name')) as HTMLInputElement
  await user.clear(first)
  await user.type(first, '새 이름')
  await user.click(screen.getByTestId('wiki-rename-space-submit'))
  expect(renameMock.mutateAsync).toHaveBeenCalledTimes(1)

  await user.click(screen.getByTestId('wiki-rename-space-cancel'))
  await user.click(screen.getByTestId('reopen'))
  const second = (await screen.findByTestId('wiki-rename-space-name')) as HTMLInputElement
  await user.clear(second)
  await user.type(second, '또 다른 이름')
  await user.click(screen.getByTestId('wiki-rename-space-submit'))
  expect(renameMock.mutateAsync).toHaveBeenCalledTimes(1)
})
