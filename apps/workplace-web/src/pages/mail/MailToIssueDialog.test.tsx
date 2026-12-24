// 메일→이슈 대화상자의 Enter 제출(WP-3427) — 제목 칸 Enter 가 「이슈 생성」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { createGate, expectBusyButton, expectReadyButton, keepClosingDialogContent, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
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
      <MailToIssueDialog open={open} messageId={11} draft={draft} mailSubject="견적 요청" onOpenChange={setOpen} onCreated={() => setOpen(false)} />
    </>
  )
}

/** 화면 설정 — 생성 요청 본문을 모은다. firstStatus 를 주면 첫 요청만 그 코드로 실패한다. */
function setup({ draft = DRAFT, firstStatus, gate }: { draft?: MailIssueDraft; firstStatus?: number; gate?: Promise<void> } = {}) {
  const bodies: unknown[] = []
  const view = renderScreen(<Harness draft={draft} />, {
    handlers: [
      http.get(`${API}/projects/:key/members`, () => HttpResponse.json([])),
      http.post(`${API}/mail/messages/11/issue`, async ({ request }) => {
        bodies.push(await request.json())
        await gate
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

// WP-3438 — 서버는 공백뿐인 제목을 400 으로 거절하므로 보내지 않는다. 글자가 있으면 앞뒤 공백은 그대로 보낸다.
test('제목이 공백뿐이면 단추가 꺼지고 Enter 도 보내지 않는다', async () => {
  const { bodies, user } = setup()
  const submit = screen.getByTestId('mail-to-issue-submit')
  fireEvent.change(titleInput(), { target: { value: '   ' } })
  expect(submit).toBeDisabled()
  pressEnter(titleInput())
  await user.click(submit)
  await settle()
  expect(bodies).toEqual([])

  fireEvent.change(titleInput(), { target: { value: ' 견적 회신 ' } })
  expect(submit).toBeEnabled()
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([{ ...PAYLOAD, title: ' 견적 회신 ' }]))
})

test('4xx 로 실패하면 Enter 로 다시 보낸다', async () => {
  const { bodies } = setup({ firstStatus: 409 })
  pressEnter(titleInput())
  expect(await screen.findByText('생성 거절')).toBeInTheDocument()
  await waitFor(() => expectReadyButton(screen.getByTestId('mail-to-issue-submit')))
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

test('만드는 동안 칸·보고자를 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
  const gate = createGate()
  // 보낸 사람이 기본 보고자인 초안 — 「나」로 바꿀 수 있는 상태에서 잠기는지 본다.
  const draft: MailIssueDraft = {
    ...DRAFT,
    sender: { address: 'kim@example.com', name: '김보냄', member: true, self: false },
    candidateProjects: [{ key: 'WP', name: 'WP 팀', senderSelectable: true, senderDefault: true }],
  }
  const { user } = setup({ draft, firstStatus: 409, gate: gate.opened })
  const submit = screen.getByTestId('mail-to-issue-submit')
  await user.click(submit)
  expectBusyButton(submit)
  expect(titleInput()).toHaveAttribute('readonly')
  expect(screen.getByTestId('issue-draft-project')).toHaveAttribute('aria-disabled', 'true')
  await user.click(screen.getByTestId('mail-to-issue-reporter-me'))
  expect(screen.getByTestId('mail-to-issue-reporter-sender')).toBeChecked()
  submit.focus()
  gate.release()
  await waitFor(() => expectReadyButton(submit))
  expect(submit).toHaveFocus()
  expect(titleInput()).not.toHaveAttribute('readonly')
})

test('AI 초안 제목이 서버 상한 200자를 넘으면 잘라 채우고 그대로 만든다', async () => {
  const { bodies } = setup({ draft: { ...DRAFT, title: '가'.repeat(250) } })
  await waitFor(() => expect(titleInput()).toHaveValue('가'.repeat(200)))
  expect(titleInput()).toHaveAttribute('maxlength', '200')
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([{ ...PAYLOAD, title: '가'.repeat(200) }]))
})

test('만들 프로젝트가 없으면 단추가 꺼진 까닭을 알린다', () => {
  setup({ draft: { ...DRAFT, suggestedProjectKey: null, candidateProjects: [] } })
  expect(screen.getByText('이슈를 만들 프로젝트가 없습니다')).toBeInTheDocument()
  expect(screen.getByTestId('mail-to-issue-submit')).toBeDisabled()
})
