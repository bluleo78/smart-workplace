// 공유 뷰 업데이트 확인 창이 닫히는 동안의 글·재누름(WP-3487) — 대상 상태는 닫는 순간 null 이 되지만 창은 애니메이션 동안 남는다.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { expectClosingWith, keepClosingDialogContent } from '@/test/dialogSubmit'

import type { SavedViewResponse } from '../../../types/savedView'
import { SharedViewUpdateConfirm } from './SharedViewUpdateConfirm'

const VIEW = { id: 1, name: '팀 보드' } as SavedViewResponse
const TEXTS = ["'팀 보드'은(는) 공유된 뷰입니다"]

/** useSavedViewState 처럼 대상을 상태로 들고, 확인은 대상이 있을 때만 갱신한다. */
function Harness({ update }: { update: (v: SavedViewResponse) => void }) {
  const [target, setTarget] = useState<SavedViewResponse | null>(VIEW)
  return (
    <SharedViewUpdateConfirm
      saved={{
        updateConfirmTarget: target,
        setUpdateConfirmTarget: setTarget,
        confirmUpdate: () => {
          if (target) update(target)
          setTarget(null)
        },
      }}
    />
  )
}

function renderConfirm() {
  keepClosingDialogContent()
  const update = vi.fn()
  render(<Harness update={update} />)
  const dialog = screen.getByRole('alertdialog')
  return { update, dialog, ok: within(dialog).getByTestId('update-view-confirm') }
}

describe('공유 뷰 업데이트 확인 창이 닫히는 동안 (WP-3487)', () => {
  test('취소해도 글이 남고, 닫히는 창의 「업데이트」는 갱신하지 않는다', () => {
    const { update, dialog, ok } = renderConfirm()

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expectClosingWith(dialog, TEXTS)

    fireEvent.click(ok)
    expect(update).not.toHaveBeenCalled()
  })

  test('업데이트하면 글이 남고, 다시 눌러도 갱신은 한 번이다', () => {
    const { update, dialog, ok } = renderConfirm()

    fireEvent.click(ok)
    expectClosingWith(dialog, TEXTS)

    fireEvent.click(ok)
    expect(update).toHaveBeenCalledTimes(1)
  })
})
