// 메일→이슈 대화상자의 Enter 제출(WP-3427) — 제목 칸 Enter 가 「이슈 생성」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { keepClosingDialogContent, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'
import type { MailIssueDraft } from '@/types/mailMessage'

import { MailToIssueDialog } from './MailToIssueDialog'

const API = '/api/v1'

const DRAFT: MailIssueDraft = {
  title: '견적 회신',
  body: '본문',
  priority: 'MID',
  suggestedProjectKey: 'WP',
  candidateProjects: [{ key: 'WP', name: 'WP 팀' }],
}

const PAYLOAD = { projectKey: 'WP', title: '견적 회신', body: '본문', priority: 'MID' }

/** 부모 흉내 — 닫혀도 컴포넌트는 남고 「다시 열기」로 같은 창을 다시 연다. */
function Harness({ draft }: { draft: MailIssueDraft }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button onClick={() => setOpen(true)}>다시 열기</button>
      <MailToIssueDialog open={open} messageId={11} draft={draft} mailSubject="견적 요청" onOpenChange={setOpen} onCreated={() => {}} />
    </>
  )
}

/** 화면 설정 — 생성 요청 본문을 모은다. firstStatus 를 주면 첫 요청만 그 코드로 실패한다. */
function setup({ draft = DRAFT, firstStatus }: { draft?: MailIssueDraft; firstStatus?: number } = {}) {
  const bodies: unknown[] = []
  const view = renderScreen(<Harness draft={draft} />, {
    handlers: [
      http.get(`${API}/projects/:key/members`, () => HttpResponse.json([])),
      http.post(`${API}/mail/messages/11/issue`, async ({ request }) => {
        bodies.push(await request.json())
        if (firstStatus && bodies.length === 1) return HttpResponse.json({ message: '생성 거절' }, { status: firstStatus })
        return HttpResponse.json({ issueKey: 'WP-9' })
      }),
    ],
  })
  return { ...view, bodies }
}

const titleInput = () => screen.getByTestId('issue-draft-title')
test('제목 칸 Enter → 단추와 같은 payload 로 한 번 만든다', async () => {
  const { bodies } = setup()
  pressEnter(titleInput())
  expect(await screen.findByText('이슈 WP-9 를 만들었습니다')).toBeInTheDocument()
  expect(bodies).toEqual([PAYLOAD])
})

test('같은 틱 Enter 두 번 → 한 번만 보낸다', async () => {
  const { bodies } = setup()
  const input = titleInput()
  pressEnterTwiceSameTick(input)
  await screen.findByText('이슈 WP-9 를 만들었습니다')
  await settle()
  expect(bodies).toHaveLength(1)
})

test('제목이 비거나 한글 확정 Enter·본문 칸 Enter 는 보내지 않는다', async () => {
  const { bodies } = setup()
  fireEvent.compositionStart(titleInput())
  fireEvent.keyDown(titleInput(), { key: 'Enter', isComposing: true, keyCode: 229 })
  pressEnter(screen.getByTestId('issue-draft-body'))
  fireEvent.change(titleInput(), { target: { value: '' } })
  pressEnter(titleInput())
  await settle()
  expect(bodies).toEqual([])
})

test('4xx 로 실패하면 Enter 로 다시 보낸다', async () => {
  const { bodies } = setup({ firstStatus: 409 })
  pressEnter(titleInput())
  expect(await screen.findByText('생성 거절')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('mail-to-issue-submit')).toBeEnabled())
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([PAYLOAD, PAYLOAD]))
})

test('성공해 닫힌 뒤 다시 열어 Enter → 다시 보낸다', async () => {
  const { bodies, user } = setup()
  pressEnter(titleInput())
  await waitFor(() => expect(screen.queryByTestId('mail-to-issue-dialog')).not.toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: '다시 열기' }))
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([PAYLOAD, PAYLOAD]))
})

test('Esc 로 닫히는 애니메이션 중 남은 제목 칸 Enter → 보내지 않는다', async () => {
  keepClosingDialogContent()
  const { bodies } = setup()
  const input = titleInput()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.getByTestId('mail-to-issue-dialog')).toHaveAttribute('data-state', 'closed')
  pressEnter(input)
  await settle()
  expect(bodies).toEqual([])
})
