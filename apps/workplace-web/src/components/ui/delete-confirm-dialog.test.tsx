// 닫히는 동안의 확인 단추 — 사라지는 애니메이션 중에 눌러도 실행되지 않아야 한다(WP-3499).
import { fireEvent, render, screen, within } from '@testing-library/react'
import { type ComponentProps, useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { expectClosingWith, keepClosingDialogContent } from '@/test/dialogSubmit'

import { DeleteConfirmDialog } from './delete-confirm-dialog'

const base = { entityName: '라벨', itemName: '버그', contentTestId: 'confirm' }

const dialog = () => screen.getByTestId('confirm')
const cancel = () => fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }))
const confirmButton = () => within(dialog()).getByRole('button', { name: '삭제' })
const confirm = () => fireEvent.click(confirmButton())

/** 단추(trigger)로 여는 창을 띄워 연다 — 열림은 공용 창 안에서만 안다. */
function openByTrigger() {
  keepClosingDialogContent()
  const onConfirm = vi.fn()
  render(<DeleteConfirmDialog {...base} trigger={<button type="button">열기</button>} onConfirm={onConfirm} />)
  fireEvent.click(screen.getByText('열기'))
  return onConfirm
}

/** 열림을 호출부가 들고 넘기는 창(메뉴에서 여는 화면과 같은 형태). */
function Controlled(props: { onConfirm: () => void; onOpenChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(true)
  return (
    <DeleteConfirmDialog
      {...base}
      onConfirm={props.onConfirm}
      open={open}
      onOpenChange={(next) => {
        props.onOpenChange(next)
        setOpen(next)
      }}
    />
  )
}

describe('DeleteConfirmDialog — 닫히는 동안의 확인(WP-3499)', () => {
  test('단추로 여는 창 — 취소한 뒤 닫히는 창의 삭제를 눌러도 부르지 않는다', () => {
    const onConfirm = openByTrigger()

    cancel()
    expectClosingWith(dialog(), ['라벨 삭제'])
    confirm()

    expect(onConfirm).not.toHaveBeenCalled()
  })

  test('단추로 여는 창 — 삭제를 두 번 눌러도 한 번만 부른다', () => {
    const onConfirm = openByTrigger()

    confirm()
    expectClosingWith(dialog(), ['라벨 삭제'])
    confirm()

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  test('열림을 넘기는 창 — 취소한 뒤 닫히는 창의 삭제를 눌러도 부르지 않는다', () => {
    keepClosingDialogContent()
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()
    render(<Controlled onConfirm={onConfirm} onOpenChange={onOpenChange} />)

    cancel()
    expectClosingWith(dialog(), ['라벨 삭제'])
    confirm()

    expect(onConfirm).not.toHaveBeenCalled()
    // 닫히는 창의 확인이 닫기를 한 번 더 알리지 않는다
    expect(onOpenChange).toHaveBeenCalledTimes(1)
  })

  test('열림을 넘기는 창 — 삭제를 두 번 눌러도 한 번만 부르고 닫기도 한 번만 알린다', () => {
    keepClosingDialogContent()
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()
    render(<Controlled onConfirm={onConfirm} onOpenChange={onOpenChange} />)

    confirm()
    confirm()

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledTimes(1)
  })

  test('취소한 뒤 다시 열면 평소처럼 삭제한다', () => {
    const onConfirm = openByTrigger()
    cancel()
    expectClosingWith(dialog(), ['라벨 삭제'])

    // 모달이 닫히는 중이라 트리거는 글자로 집는다
    fireEvent.click(screen.getByText('열기'))
    expect(dialog()).toHaveAttribute('data-state', 'open')
    confirm()

    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  test('pending 을 넘긴 창은 누른 뒤에도 열려 있고, 처리가 끝나면 다시 누를 수 있다', () => {
    keepClosingDialogContent()
    const onConfirm = vi.fn()
    const props: ComponentProps<typeof DeleteConfirmDialog> = { ...base, onConfirm, open: true, onOpenChange: vi.fn() }
    const { rerender } = render(<DeleteConfirmDialog {...props} pending={false} />)

    confirm()
    expect(dialog()).toHaveAttribute('data-state', 'open')
    expect(onConfirm).toHaveBeenCalledTimes(1)

    rerender(<DeleteConfirmDialog {...props} pending />)
    expect(confirmButton()).toBeDisabled()

    // 요청이 실패해 처리 중이 풀린 경우
    rerender(<DeleteConfirmDialog {...props} pending={false} />)
    confirm()
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })
})
