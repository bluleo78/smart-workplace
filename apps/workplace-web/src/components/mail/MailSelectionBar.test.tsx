// 메일 선택 막대(WP-2541) 테스트 — 개수·낭독 문구, 단추별 콜백, avail 에 따른 노출, 옮기기 메뉴 선택, 모두 선택 체크박스 상태.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import type { MailMoveAvailability, MailMoveTargetOption } from '@/lib/mailMoveActions'

import { MailSelectionBar } from './MailSelectionBar'

const ALL: MailMoveAvailability = { archive: true, move: true, trash: true, restore: true }
const TARGETS: MailMoveTargetOption[] = [
  { key: 'inbox', label: '받은편지함', target: { kind: 'INBOX' }, depth: 0, selectable: true, section: 'base' },
]

function setup(over: Partial<Parameters<typeof MailSelectionBar>[0]> = {}) {
  const fns = {
    onToggleAll: vi.fn(),
    onMarkRead: vi.fn(),
    onArchive: vi.fn(),
    onTrash: vi.fn(),
    onRestore: vi.fn(),
    onMove: vi.fn(),
    onClear: vi.fn(),
  }
  render(<MailSelectionBar count={3} allSelected={false} avail={ALL} targets={TARGETS} {...fns} {...over} />)
  return fns
}

test('개수 글자와 toolbar 이름이 보인다(낭독은 페이지 테스트가 본다)', () => {
  setup()
  expect(screen.getByTestId('mail-selection-count').textContent).toBe('3개 선택')
  expect(screen.getByRole('toolbar', { name: '메일 일괄 작업' })).toBeTruthy()
})

test('단추 콜백', async () => {
  const user = userEvent.setup()
  const f = setup()
  await user.click(screen.getByTestId('mail-bulk-read'))
  await user.click(screen.getByTestId('mail-bulk-archive'))
  await user.click(screen.getByTestId('mail-bulk-trash'))
  await user.click(screen.getByTestId('mail-bulk-restore'))
  await user.click(screen.getByTestId('mail-bulk-clear'))
  expect(f.onMarkRead).toHaveBeenCalledTimes(1)
  expect(f.onArchive).toHaveBeenCalledTimes(1)
  expect(f.onTrash).toHaveBeenCalledTimes(1)
  expect(f.onRestore).toHaveBeenCalledTimes(1)
  expect(f.onClear).toHaveBeenCalledTimes(1)
})

test('avail 이 꺼진 단추는 없다', () => {
  setup({ avail: { archive: false, move: false, trash: false, restore: false } })
  for (const id of ['archive', 'move', 'trash', 'restore']) expect(screen.queryByTestId('mail-bulk-' + id)).toBeNull()
  expect(screen.getByTestId('mail-bulk-read')).toBeTruthy()
  expect(screen.getByTestId('mail-bulk-clear')).toBeTruthy()
})

test('옮기기 메뉴에서 대상을 고르면 onMove', async () => {
  const user = userEvent.setup()
  const f = setup()
  await user.click(screen.getByTestId('mail-bulk-move'))
  await user.click(await screen.findByTestId('mail-bulk-move-target-inbox'))
  expect(f.onMove).toHaveBeenCalledWith({ kind: 'INBOX' })
})

test('모두 선택 체크박스 — 일부 선택이면 indeterminate, 누르면 onToggleAll', async () => {
  const user = userEvent.setup()
  const f = setup()
  const box = screen.getByTestId('mail-select-all') as HTMLInputElement
  expect(box.getAttribute('aria-label')).toBe('모두 선택')
  expect(box.indeterminate).toBe(true)
  await user.click(box)
  expect(f.onToggleAll).toHaveBeenCalledTimes(1)
})

test('전체 선택이면 indeterminate 아님', () => {
  setup({ allSelected: true })
  expect((screen.getByTestId('mail-select-all') as HTMLInputElement).indeterminate).toBe(false)
})
