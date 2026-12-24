// 노트→이슈 대화상자의 Enter 제출(WP-3427) — 제목 칸 Enter 가 「이슈 생성」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지. 늦게 온 프로젝트 목록·프로젝트 없음도 본다(WP-3438).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { useAllProjects } from '@/hooks/queries/useProjects'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { createGate, expectBusyButton, expectReadyButton, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectResponse } from '@/types/project'

import { createProject } from '../../../e2e/factories/project.factory'
import { WikiCreateIssueDialog } from './WikiCreateIssueDialog'

const API = '/api/v1'

const { goOffline, goOnline } = controlOnline()

const PAYLOAD = { actionType: 'issue.create', params: { projectKey: 'WP', title: '선택 제목', body: '선택 본문', priority: 'MID' } }

/** 부모 흉내 — 프로젝트 목록이 화면에 반영되면 「열기」가 나온다(제목·본문 초기값은 열 때 정해지고, 프로젝트는 목록이 늦게 오면 그때 채워진다). */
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

const WP = createProject({ id: 1, key: 'WP', name: 'WP 팀', type: 'TEAM' })
const ME = createProject({ id: 2, key: 'ME', name: '내 프로젝트', type: 'PERSONAL', isDefault: true })

/**
 * 프로젝트 목록·이슈 생성 응답 — 생성 요청 본문을 bodies 에 모은다.
 * content 는 응답할 때마다 읽어, 바꾼 뒤 다시 받게 할 수 있다. listGate·gate 는 목록·생성 응답을 붙들고, firstStatus 를 주면 첫 생성만 실패한다.
 */
function dialogApi({ content = () => [WP], listGate, firstStatus, gate }: { content?: () => ProjectResponse[]; listGate?: Promise<void>; firstStatus?: number; gate?: Promise<void> }) {
  const bodies: unknown[] = []
  const handlers = [
    http.get(`${API}/projects`, async () => {
      await listGate
      const items = content()
      return HttpResponse.json({ content: items, page: 0, size: 100, totalElements: items.length, totalPages: 1 })
    }),
    http.post(`${API}/actions/confirm`, async ({ request }) => {
      bodies.push(await request.json())
      await gate
      if (firstStatus && bodies.length === 1) return new HttpResponse(null, { status: firstStatus })
      return HttpResponse.json({ id: 9, projectKey: 'WP', number: 9, title: '선택 제목' }, { status: 201 })
    }),
  ]
  return { bodies, handlers }
}

/** 화면을 띄우고 대화상자를 연다. firstStatus 를 주면 첫 요청만 실패한다. */
async function setup(options: { firstStatus?: number; gate?: Promise<void> } = {}) {
  const { bodies, handlers } = dialogApi(options)
  const view = renderScreen(<Harness />, { handlers })
  await view.user.click(await screen.findByRole('button', { name: '열기' }))
  return { ...view, bodies }
}

const titleInput = () => screen.getByTestId('issue-draft-title')
const bodyInput = () => screen.getByTestId('issue-draft-body')
const submitButton = () => screen.getByTestId('wiki-create-issue-confirm')
const projectSelect = () => screen.getByTestId('issue-draft-project')

/** 처음부터 열린 창 — 프로젝트 목록이 화면에 반영됐는지는 「목록 N개」 글자로 안다(WP-3438). */
function OpenHarness({ title = '선택 제목' }: { title?: string }) {
  const { data } = useAllProjects()
  return (
    <>
      {data && <span>{`목록 ${data.content.length}개`}</span>}
      <WikiCreateIssueDialog open initialTitle={title} initialBody="선택 본문" onCreated={() => {}} onClose={() => {}} />
    </>
  )
}

/** 창을 먼저 연 화면 — 목록 응답은 listGate 가 풀릴 때까지 붙든다(WP-3438). */
function setupLate(content: () => ProjectResponse[], listGate?: Promise<void>) {
  const { bodies, handlers } = dialogApi({ content, listGate })
  return { ...renderScreen(<OpenHarness />, { handlers }), bodies }
}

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
  pressEnter(bodyInput())
  fireEvent.change(titleInput(), { target: { value: '  ' } })
  pressEnter(titleInput())
  await settle()
  expect(bodies).toEqual([])
  // 공백뿐인 제목이면 단추도 꺼진다 — Enter 와 같은 판정(WP-3438).
  expect(submitButton()).toBeDisabled()
})

test('창을 연 뒤 목록이 오면 기본 프로젝트가 골라지고, 그사이 고친 제목·본문으로 만든다', async () => {
  const gate = createGate()
  // 첫 항목이 아니라 개인 기본 프로젝트가 골라지는지 보려고 팀을 앞에 둔다.
  const { bodies } = setupLate(() => [WP, ME], gate.opened)
  expect(submitButton()).toBeDisabled()
  fireEvent.change(titleInput(), { target: { value: '고친 제목' } })
  fireEvent.change(bodyInput(), { target: { value: '고친 본문' } })
  pressEnter(titleInput())
  await settle()
  expect(bodies).toEqual([])

  gate.release()
  await waitFor(() => expect(projectSelect()).toHaveTextContent('내 프로젝트'))
  expect(titleInput()).toHaveValue('고친 제목')
  expect(bodyInput()).toHaveValue('고친 본문')
  expect(submitButton()).toBeEnabled()
  pressEnter(titleInput())
  await settle()
  expect(bodies).toEqual([{ actionType: 'issue.create', params: { projectKey: 'ME', title: '고친 제목', body: '고친 본문', priority: 'MID' } }])
})

test('목록을 다시 받아 기본 프로젝트가 달라져도 고른 프로젝트는 그대로다', async () => {
  let projects = [WP]
  const { bodies, queryClient } = setupLate(() => projects)
  await waitFor(() => expect(projectSelect()).toHaveTextContent('WP 팀'))

  projects = [ME, WP]
  await act(() => queryClient.invalidateQueries())
  expect(await screen.findByText('목록 2개')).toBeInTheDocument()
  expect(projectSelect()).toHaveTextContent('WP 팀')
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([PAYLOAD]))
})

test('프로젝트가 하나도 없으면 단추가 꺼져 있고 Enter 도 보내지 않는다', async () => {
  const { bodies } = setupLate(() => [])
  expect(await screen.findByText('목록 0개')).toBeInTheDocument()
  // 단추가 꺼진 까닭을 알린다(WP-3438).
  expect(screen.getByText('이슈를 만들 프로젝트가 없습니다')).toBeInTheDocument()
  expect(submitButton()).toBeDisabled()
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
  const submit = submitButton()
  await user.click(submit)
  expectBusyButton(submit)
  expect(titleInput()).toHaveAttribute('readonly')
  expect(bodyInput()).toHaveAttribute('readonly')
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
  await user.click(submitButton())
  await waitFor(() => expect(bodies).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByRole('button', { name: '열기' }))
  gate.release()
  await settle()
  expect(screen.getByTestId('wiki-create-issue-dialog')).toBeInTheDocument()
})

test('프로젝트 목록을 못 받으면 까닭과 「다시 시도」를 보이고, 다시 받으면 쓴 내용으로 만든다', async () => {
  const { bodies, handlers } = dialogApi({})
  let fail = true
  const { user } = renderScreen(<OpenHarness />, {
    handlers: [http.get(`${API}/projects`, () => (fail ? new HttpResponse(null, { status: 500 }) : undefined)), ...handlers],
  })
  expect(await screen.findByText('프로젝트를 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.queryByText('이슈를 만들 프로젝트가 없습니다')).not.toBeInTheDocument()
  expect(submitButton()).toBeDisabled()
  fireEvent.change(titleInput(), { target: { value: '고친 제목' } })

  fail = false
  await user.click(screen.getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(projectSelect()).toHaveTextContent('WP 팀'))
  expect(screen.queryByText('프로젝트를 불러오지 못했습니다')).not.toBeInTheDocument()
  // 이어 누른 Enter 가 「취소」를 눌러 쓴 글을 잃지 않게 초점은 제목 칸으로 간다.
  await waitFor(() => expect(titleInput()).toHaveFocus())
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([{ ...PAYLOAD, params: { ...PAYLOAD.params, title: '고친 제목' } }]))
})

test('고른 글이 길어도 제목은 서버 상한 200자로 채우고, 칸에도 그 이상 못 넣는다', async () => {
  const { bodies, handlers } = dialogApi({})
  renderScreen(<OpenHarness title={`${'가'.repeat(199)}😀`} />, { handlers })
  await waitFor(() => expect(submitButton()).toBeEnabled())
  expect(titleInput()).toHaveValue('가'.repeat(199))
  expect(titleInput()).toHaveAttribute('maxlength', '200')
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([{ ...PAYLOAD, params: { ...PAYLOAD.params, title: '가'.repeat(199) } }]))
})

test('연결이 끊긴 채 열면 끊김을 알리고, 다시 연결되면 이어 받아 만들 수 있다', async () => {
  goOffline()
  const { bodies } = setupLate(() => [WP])
  expect(await screen.findByText(LIST_PAUSED_LABEL)).toBeInTheDocument()
  expect(submitButton()).toBeDisabled()

  goOnline()
  await waitFor(() => expect(projectSelect()).toHaveTextContent('WP 팀'))
  expect(screen.queryByText(LIST_PAUSED_LABEL)).not.toBeInTheDocument()
  pressEnter(titleInput())
  await waitFor(() => expect(bodies).toEqual([PAYLOAD]))
})
