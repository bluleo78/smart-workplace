// 노트 페이지 삭제 확인 — 닫히는 동안 글을 지키고, 닫히는 창의 「삭제」는 아무것도 지우지 않는다(WP-3487).
import { fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { expectClosingWith, keepClosingDialogContent } from '@/test/dialogSubmit'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WikiDeletePageDialog } from './WikiDeletePageDialog'

const TARGETS = [
  { title: '회의록', hasChildren: true },
  { title: '일지', hasChildren: false },
]
const TEXTS = ['"회의록" 페이지를 삭제할까요?', '하위 페이지도 함께 삭제되며']

/**
 * WikiSidebar 처럼 대상에서 제목·하위 여부를 파생해 넘기는 부모.
 * onConfirm 은 막는 조건 없이 부른다(WikiEditor 의 삭제 처리기와 같은 모양).
 */
function DeleteHost({ onDelete }: { onDelete: () => void }) {
  const [target, setTarget] = useState<(typeof TARGETS)[number] | null>(TARGETS[0])
  return (
    <>
      <button type="button" onClick={() => setTarget(TARGETS[1])}>
        일지 삭제 열기
      </button>
      <WikiDeletePageDialog
        open={target != null}
        onOpenChange={(open) => !open && setTarget(null)}
        pageTitle={target?.title ?? ''}
        hasChildren={target?.hasChildren ?? false}
        onConfirm={() => {
          onDelete()
          setTarget(null)
        }}
      />
    </>
  )
}

function open() {
  keepClosingDialogContent()
  const onDelete = vi.fn()
  renderWithProviders(<DeleteHost onDelete={onDelete} />)
  return { onDelete, dialog: screen.getByTestId('wiki-delete-dialog') }
}

describe('WikiDeletePageDialog — 확인 창이 닫히는 동안(WP-3487)', () => {
  it('취소해도 이름·하위 경고가 그대로이고 닫히는 창의 삭제는 아무것도 지우지 않는다', () => {
    const { onDelete, dialog } = open()
    fireEvent.click(within(dialog).getByText('취소'))
    expectClosingWith(dialog, TEXTS)
    fireEvent.click(within(dialog).getByText('삭제'))
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('확인해서 닫아도 글이 그대로이고, 다시 눌러도 삭제는 1번이다', () => {
    const { onDelete, dialog } = open()
    fireEvent.click(within(dialog).getByText('삭제'))
    expectClosingWith(dialog, TEXTS)
    fireEvent.click(within(dialog).getByText('삭제'))
    expect(onDelete).toHaveBeenCalledTimes(1)
    expectClosingWith(dialog, TEXTS)
  })

  it('닫은 뒤 다른 페이지를 열면 바로 그 이름이 보이고 옛 하위 경고가 없다', () => {
    const { dialog } = open()
    fireEvent.click(within(dialog).getByText('취소'))
    // 닫히는 창이 모달이라 바깥 단추는 접근성 트리에서 숨어 있다 — 글자로 찾는다.
    fireEvent.click(screen.getByText('일지 삭제 열기'))
    const next = screen.getByTestId('wiki-delete-dialog')
    expect(next).toHaveTextContent('"일지" 페이지를 삭제할까요?')
    expect(next).not.toHaveTextContent('회의록')
    expect(next).not.toHaveTextContent('하위 페이지도 함께 삭제되며')
  })
})
