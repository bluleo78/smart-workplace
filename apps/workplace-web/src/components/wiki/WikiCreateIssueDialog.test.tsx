// 노트→이슈 대화상자의 Enter 제출(WP-3427) — 제목 칸 Enter 가 「이슈 생성」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { useAllProjects } from '@/hooks/queries/useProjects'
import { createGate, expectBusyButton, expectReadyButton, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'

import { WikiCreateIssueDialog } from './WikiCreateIssueDialog'

const API = '/api/v1'

const PAYLOAD = { actionType: 'issue.create', params: { projectKey: 'WP', title: '선택 제목', body: '선택 본문', priority: 'MID' } }

/** 부모 흉내 — 프로젝트 목록이 화면에 반영되면 「열기」가 나온다(폼 초기값은 열 때 정해진다). */
function Harness() {
  const [open, setOpen] = useState(false)
  // 대화상자와 같은 조회 캐시를 본다 — 고정 시간 대신 반영을 기다리려고.
  const { isSuccess } = useAllProjects()
  return (
    <>
      {isSuccess && <button onClick={() => setOpen(true)}>열기</button>}
      <WikiCreateIssueDialog open={open} initialTitle="선택 제목" initialBody="선택 본문" onCreated={() => {}} onClose={() => setOpen(false)} />
    </>
  )
}

/** 화면을 띄우고 대화상자를 연다 — 생성 요청 본문을 모은다. firstStatus 를 주면 첫 요청만 실패한다. */
async function setup({ firstStatus, gate }: { firstStatus?: number; gate?: Promise<void> } = {}) {
  const bodies: unknown[] = []
  const view = renderScreen(<Harness />, {
    handlers: [
      http.get(`${API}/projects`, () =>
        HttpResponse.json({ content: [{ id: 1, key: 'WP', name: 'WP 팀', type: 'TEAM' }], page: 0, size: 100, totalElements: 1, totalPages: 1 }),
      ),
      http.post(`${API}/actions/confirm`, async ({ request }) => {
        bodies.push(await request.json())
        await gate
        if (firstStatus && bodies.length === 1) return new HttpResponse(null, { status: firstStatus })
        return HttpResponse.json({ id: 9, projectKey: 'WP', number: 9, title: '선택 제목' }, { status: 201 })
      }),
    ],
  })
  await view.user.click(await screen.findByRole('button', { name: '열기' }))
  return { ...view, bodies }
}

const titleInput = () => screen.getByTestId('issue-draft-title')
test('제목 칸 Enter → 단추와 같은 payload 로 한 번 만든다', async () => {
  const { bodies } = await setup()
  pressEnter(titleInput())
  await waitFor(() => expect(screen.queryByTestId('wiki-create-issue-dialog')).not.toBeInTheDocument())
  expect(bodies).toEqual([PAYLOAD])
})

test('같은 틱 Enter 두 번 → 한 번만 보낸다', async () => {
  const { bodies } = await setup()
  const input = titleInput()
  pressEnterTwiceSameTick(input)
  await settle()
  expect(bodies).toHaveLength(1)
})

test('제목이 비거나 한글 확정 Enter·본문 칸 Enter 는 보내지 않는다', async () => {
  const { bodies } = await setup()
  fireEvent.compositionStart(titleInput())
  fireEvent.keyDown(titleInput(), { key: 'Enter', isComposing: true, keyCode: 229 })
  pressEnter(screen.getByTestId('issue-draft-body'))
  fireEvent.change(titleInput(), { target: { value: '  ' } })
  pressEnter(titleInput())
  await settle()
  expect(bodies).toEqual([])
})

test('4xx 로 실패하면 Enter 로 다시 보낸다', async () => {
  const { bodies } = await setup({ firstStatus: 409 })
  pressEnter(titleInput())
  expect(await screen.findByText('이슈 생성에 실패했습니다.')).toBeInTheDocument()
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([PAYLOAD, PAYLOAD]))
})

test('만드는 동안 칸을 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
  const gate = createGate()
  const { user } = await setup({ firstStatus: 500, gate: gate.opened })
  const submit = screen.getByTestId('wiki-create-issue-confirm')
  await user.click(submit)
  expectBusyButton(submit)
  expect(titleInput()).toHaveAttribute('readonly')
  expect(screen.getByTestId('issue-draft-body')).toHaveAttribute('readonly')
  // 선택 칸은 눌러도 목록이 열리지 않는다.
  await user.click(screen.getByTestId('issue-draft-priority'))
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(screen.getByTestId('issue-draft-priority')).toHaveAttribute('aria-disabled', 'true')
  submit.focus()
  gate.release()
  await waitFor(() => expectReadyButton(submit))
  expect(submit).toHaveFocus()
  expect(titleInput()).not.toHaveAttribute('readonly')
  await user.click(screen.getByTestId('issue-draft-priority'))
  expect(await screen.findByRole('listbox')).toBeInTheDocument()
})

test('만드는 중 취소하고 다시 연 창은 앞 요청이 끝나도 열려 있다', async () => {
  const gate = createGate()
  const { user, bodies } = await setup({ gate: gate.opened })
  await user.click(screen.getByTestId('wiki-create-issue-confirm'))
  await waitFor(() => expect(bodies).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByRole('button', { name: '열기' }))
  gate.release()
  await settle()
  expect(screen.getByTestId('wiki-create-issue-dialog')).toBeInTheDocument()
})
