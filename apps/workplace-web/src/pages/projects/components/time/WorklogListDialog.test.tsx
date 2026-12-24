// 작업 기록 지우기 확인 창이 닫히는 동안의 글·단추(WP-3487).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { createGate, expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'

import type { IssueWorklog } from '../../../../types/issueWorklog'
import { WorklogListDialog } from './WorklogListDialog'

const LOG: IssueWorklog = {
  id: 3,
  author: { username: 'hong', name: '홍길동' },
  workDate: `${new Date().getFullYear()}-06-15`,
  minutes: 90,
  note: null,
  createdAt: '2026-06-15T00:00:00Z',
  canEdit: true,
  canDelete: true,
}
const TEXTS = [
  '작업 기록을 지울까요?',
  '홍길동 님의 6월 15일 1시간 30분 기록을 지웁니다. 쓴 시간에서 빠지고 되돌릴 수 없습니다.',
]

/** 기록 하나를 띄우고 「지우기」로 확인 창을 연다. respond 가 DELETE 응답을 정한다. */
async function openConfirm(respond: () => Response | Promise<Response> = () => new HttpResponse(null, { status: 204 })) {
  keepClosingDialogContent()
  const deleted: number[] = []
  renderScreen(
    <WorklogListDialog projectKey="WP" number={7} open onOpenChange={() => {}} worklogs={[LOG]} onEdit={() => {}} />,
    {
      handlers: [
        http.delete('/api/v1/projects/WP/issues/7/worklogs/:id', ({ params }) => {
          deleted.push(Number(params.id))
          return respond()
        }),
      ],
    },
  )
  const reopen = async () => {
    // 확인 창이 닫히는 중에도 목록 창의 단추는 그대로 누를 수 있게 DOM 에서 직접 찾는다.
    fireEvent.click(screen.getByLabelText('1시간 30분 기록 지우기'))
    const dialog = await screen.findByRole('alertdialog')
    return { dialog, ok: within(dialog).getByTestId('worklog-delete-confirm') }
  }
  return { ...(await reopen()), reopen, deleted }
}

describe('작업 기록 지우기 확인 창이 닫히는 동안 (WP-3487)', () => {
  test('취소해도 글이 남고, 닫히는 창의 「지우기」는 요청하지 않는다', async () => {
    const { dialog, ok, deleted } = await openConfirm()

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expectClosingWith(dialog, TEXTS)

    fireEvent.click(ok)
    await settle()
    expect(deleted).toEqual([])
  })

  test('지운 뒤 닫히는 동안에도 글이 남고 단추가 꺼진 채이며, 요청은 한 번이다', async () => {
    const gate = createGate()
    const { dialog, ok, deleted } = await openConfirm(async () => {
      await gate.opened
      return new HttpResponse(null, { status: 204 })
    })

    fireEvent.click(ok)
    await waitFor(() => expect(ok).toBeDisabled())
    gate.release()

    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))
    expectClosingWith(dialog, TEXTS)
    expect(ok).toBeDisabled()
    fireEvent.click(ok)
    await settle()
    expect(deleted).toEqual([3])
  })

  test('지우기가 실패해 닫힌 뒤 다시 열면 단추가 켜져 있다', async () => {
    const { dialog, ok, reopen } = await openConfirm(() => HttpResponse.json({}, { status: 500 }))

    fireEvent.click(ok)
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))

    const again = await reopen()
    expect(again.ok).toBeEnabled()
  })
})
