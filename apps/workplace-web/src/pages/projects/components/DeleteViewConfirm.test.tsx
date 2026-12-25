// 저장된 뷰 삭제 확인 창이 닫히는 동안의 글·재누름(WP-3487) — 호출부는 닫는 순간 대상을 비우지만 창은 애니메이션 동안 남는다.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { expectClosingWith, keepClosingDialogContent } from '@/test/dialogSubmit'

import { DeleteViewConfirm } from './DeleteViewConfirm'

const VIEWS = [
  { id: 1, name: '팀 보드' },
  { id: 2, name: '내 할 일' },
]
const TEXTS = ["'팀 보드' 뷰를 삭제하시겠습니까?"]

/** ViewChipBar·AllIssuesViewChips 처럼 대상 id 만 들고 이름은 목록에서 찾는 부모. */
function Harness({ onDelete }: { onDelete: (id: number) => void }) {
  const [targetId, setTargetId] = useState<number | null>(1)
  return (
    <>
      <button onClick={() => setTargetId(2)}>내 할 일 삭제 열기</button>
      <DeleteViewConfirm
        open={targetId !== null}
        targetName={VIEWS.find((v) => v.id === targetId)?.name}
        onClose={() => setTargetId(null)}
        onConfirm={() => {
          if (targetId !== null) onDelete(targetId)
        }}
      />
    </>
  )
}

function renderConfirm() {
  keepClosingDialogContent()
  const onDelete = vi.fn()
  render(<Harness onDelete={onDelete} />)
  const dialog = screen.getByRole('alertdialog')
  return { onDelete, dialog, ok: within(dialog).getByRole('button', { name: '삭제' }) }
}

describe('저장된 뷰 삭제 확인 창이 닫히는 동안 (WP-3487)', () => {
  test('취소해도 뷰 이름이 남고, 닫히는 창의 「삭제」는 지우지 않는다', () => {
    const { onDelete, dialog, ok } = renderConfirm()

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expectClosingWith(dialog, TEXTS)

    fireEvent.click(ok)
    expect(onDelete).not.toHaveBeenCalled()
  })

  test('삭제하면 뷰 이름이 남고, 다시 눌러도 삭제는 한 번이다', () => {
    const { onDelete, dialog, ok } = renderConfirm()

    fireEvent.click(ok)
    expectClosingWith(dialog, TEXTS)

    fireEvent.click(ok)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  test('닫은 뒤 다른 뷰를 열면 바로 그 이름이 보인다', () => {
    const { dialog } = renderConfirm()

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    // 닫히는 창이 모달이라 바깥 단추는 접근성 트리에서 숨어 있다 — 글자로 찾는다.
    fireEvent.click(screen.getByText('내 할 일 삭제 열기'))
    expect(screen.getByRole('alertdialog')).toHaveTextContent("'내 할 일' 뷰를 삭제하시겠습니까?")
  })
})
