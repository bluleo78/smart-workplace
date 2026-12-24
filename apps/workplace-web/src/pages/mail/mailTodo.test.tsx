// 메일 할 일 제안 화면(WP-2392) — 담기 대화상자(멤버 프로젝트만·앞 요청이 새 대화상자를 닫지 않음 — 리뷰 후속), 묶음·카드 셀·같은 메일 건수·마감 배지, 「할 일 아님」, 빈 상태, 「담은 할 일」 탭, 조회 실패.
// 사이드바·라우팅은 Task 5 의 e2e 가 본다. 여기서는 MailTodoPage 만 renderScreen 으로 띄운다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'

import { currentHistoryIdx } from '@/lib/historyParam'
import { createGate, expectBusyButton, expectReadyButton, keepClosingDialogContent, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { goBack } from '@/test/history'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { pressTab } from '@/test/pressTab'
import { renderScreen } from '@/test/renderScreen'
import type { PageResponse } from '@/types/common'
import type { MailTodoList, MailTodoSuggestion } from '@/types/mailTodo'
import type { ProjectResponse, ProjectType } from '@/types/project'

import { MailTodoPage } from './MailTodoPage'

const API = '/api/v1'

// 화면의 끊김 status(MailPausedStatus)가 사이드바와 같은 계정 목록을 읽는다 — 이 파일의 관심사가 아니라 빈 목록으로 답한다(WP-3473).
beforeEach(() => server.use(http.get(`${API}/mail/accounts`, () => HttpResponse.json([]))))

/** 제안 한 건 — 마감·근거 등은 케이스별로 덮어쓴다. */
function todo(overrides: Partial<MailTodoSuggestion> = {}): MailTodoSuggestion {
  return {
    id: 1,
    kind: 'MY_TASK',
    status: 'SUGGESTED',
    title: '견적서 보내기',
    dueDate: null,
    evidence: '금요일까지 견적서 부탁드립니다',
    messageId: 11,
    accountId: 1,
    subject: '견적 요청',
    fromName: '김지은',
    fromAddress: 'jieun@test.local',
    receivedAt: '2026-12-01T00:00:00Z',
    mailUrl: '/mail/1?messageId=11',
    issueKey: null,
    createdAt: '2026-12-01T00:00:00Z',
    delayed: false,
    autoCompletedAt: null,
    replyExcerpt: null,
    replyMailUrl: null,
    undoable: false,
    likelyDoneKind: null,
    likelyDoneAt: null,
    likelyDoneExcerpt: null,
    likelyDoneMailUrl: null,
    decidedAt: null,
    ...overrides,
  }
}

const list = (items: MailTodoSuggestion[], suggestedCount = items.length, acceptedCount = 0, doneCount = 0): MailTodoList => ({ items, suggestedCount, acceptedCount, doneCount, defaultProjectKey: 'WP' })

const THREE = [
  todo({ id: 1, dueDate: '2020-01-02' }),
  todo({ id: 2, title: '계약서 검토', evidence: null }),
  todo({ id: 3, kind: 'AWAITING_REPLY', title: '회신 받기', evidence: '확인 후 알려 주세요', messageId: 12, subject: null, fromName: null, fromAddress: 'park@test.local' }),
]

test('제안 목록 — 종류별 묶음, 카드 셀, 같은 메일 건수, 지난 마감 배지', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(THREE)))],
  })
  expect(await screen.findByTestId('mail-todo-group-MY_TASK')).toHaveTextContent('내가 할 일 2')
  expect(screen.getByTestId('mail-todo-group-AWAITING_REPLY')).toHaveTextContent('회신 대기 1')

  const first = screen.getByTestId('mail-todo-card-1')
  expect(first).toHaveTextContent('견적서 보내기')
  expect(first).toHaveTextContent('「금요일까지 견적서 부탁드립니다」')
  expect(first).toHaveTextContent('김지은')
  expect(first).toHaveTextContent('견적 요청')
  expect(within(first).getByRole('link')).toHaveAttribute('href', '/mail/1?messageId=11')
  expect(first).toHaveTextContent('같은 메일에서 2건')
  expect(screen.getByTestId('mail-todo-card-2')).toHaveTextContent('같은 메일에서 2건')

  const reply = screen.getByTestId('mail-todo-card-3')
  expect(reply).not.toHaveTextContent('같은 메일에서')
  expect(reply.textContent).toContain('보낸 메일: 「확인 후 알려 주세요」')
  expect(reply).toHaveTextContent('park@test.local')
  expect(reply).toHaveTextContent('(제목 없음)')

  const due = screen.getByTestId('mail-todo-due-1')
  expect(due).toHaveAttribute('data-tone', 'overdue')
  expect(due.textContent?.startsWith('지남 · ')).toBe(true)
  expect(screen.queryByTestId('mail-todo-due-2')).not.toBeInTheDocument()
})

test('「할 일 아님」 — dismiss 1회 요청, 다시 받은 목록에서 카드가 빠지고 토스트', async () => {
  let items = [...THREE]
  let dismissed = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(items))),
      http.post(`${API}/mail/todo-suggestions/:id/dismiss`, ({ params }) => {
        dismissed += 1
        items = items.filter((i) => String(i.id) !== params.id)
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-2')
  await user.click(screen.getByTestId('mail-todo-dismiss-2'))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-card-2')).not.toBeInTheDocument())
  expect(dismissed).toBe(1)
  expect(await screen.findByText('할 일 아님으로 옮겼습니다')).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-card-1')).toBeInTheDocument()
})

test('「할 일 아님」을 두 카드에 연달아 눌러 앞 요청만 실패하면 앞 카드 버튼이 다시 켜진다', async () => {
  // 앞 요청은 뒤 요청이 끝난 뒤 실패로 돌아온다 — mutate() 콜백만 쓰면 앞 카드가 계속 비활성으로 남던 경우(WP-2392 리뷰).
  let releaseFirst: () => void = () => {}
  const firstGate = new Promise<void>((r) => { releaseFirst = r })
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(THREE))),
      http.post(`${API}/mail/todo-suggestions/:id/dismiss`, async ({ params }) => {
        if (params.id === '1') {
          await firstGate
          return HttpResponse.json({ message: '잠시 뒤 다시 시도해 주세요' }, { status: 500 })
        }
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-1')
  await user.click(screen.getByTestId('mail-todo-dismiss-1'))
  await waitFor(() => expect(screen.getByTestId('mail-todo-dismiss-1')).toBeDisabled())
  expect(screen.getByTestId('mail-todo-accept-1')).toBeDisabled()
  await user.click(screen.getByTestId('mail-todo-dismiss-2'))
  await screen.findByText('할 일 아님으로 옮겼습니다')
  releaseFirst()
  await waitFor(() => expect(screen.getByTestId('mail-todo-dismiss-1')).toBeEnabled())
  expect(screen.getByTestId('mail-todo-accept-1')).toBeEnabled()
})

test('제안 카드 단추 순서는 「할 일 아님」·「이미 완료」·「담기」', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([todo({ id: 1 })])))],
  })
  const card = await screen.findByTestId('mail-todo-card-1')
  const buttons = within(card).getAllByRole('button').map((b) => b.textContent?.trim())
  expect(buttons).toEqual(['할 일 아님', '이미 완료', '담기'])
  expect(screen.getByTestId('mail-todo-complete-1')).toBeInTheDocument()
})

test('「이미 완료」 — complete 1회 요청, 카드가 빠지고 토스트, 「되돌리기」로 reopen 을 부르면 제안 복귀 토스트', async () => {
  let items = [...THREE]
  const calls: string[] = []
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(items))),
      http.post(`${API}/mail/todo-suggestions/:id/complete`, ({ params }) => {
        calls.push(`complete ${params.id}`)
        items = items.filter((i) => String(i.id) !== params.id)
        return new HttpResponse(null, { status: 204 })
      }),
      http.post(`${API}/mail/todo-suggestions/:id/reopen`, ({ params }) => {
        calls.push(`reopen ${params.id}`)
        items = [...THREE]
        return HttpResponse.json({ status: 'SUGGESTED' })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-2')
  await user.click(screen.getByTestId('mail-todo-complete-2'))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-card-2')).not.toBeInTheDocument())
  expect(await screen.findByText('완료로 옮겼습니다')).toBeInTheDocument()
  expect(calls).toEqual(['complete 2'])

  await user.click(await screen.findByRole('button', { name: '되돌리기' }))
  expect(await screen.findByText('제안으로 되돌렸습니다')).toBeInTheDocument()
  expect(calls).toEqual(['complete 2', 'reopen 2'])
  expect(await screen.findByTestId('mail-todo-card-2')).toBeInTheDocument()
})

test('reopen 응답이 ACCEPTED 면 「담은 할 일로 옮겼습니다」 토스트', async () => {
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(THREE))),
      http.post(`${API}/mail/todo-suggestions/:id/complete`, () => new HttpResponse(null, { status: 204 })),
      http.post(`${API}/mail/todo-suggestions/:id/reopen`, () => HttpResponse.json({ status: 'ACCEPTED' })),
    ],
  })
  await screen.findByTestId('mail-todo-card-1')
  await user.click(screen.getByTestId('mail-todo-complete-1'))
  await user.click(await screen.findByRole('button', { name: '되돌리기' }))
  expect(await screen.findByText('담은 할 일로 옮겼습니다')).toBeInTheDocument()
})

test('「이미 완료」 요청 중에는 그 카드 단추가 모두 비활성이고 끝나면 다시 켜진다', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => { release = r })
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(THREE))),
      http.post(`${API}/mail/todo-suggestions/:id/complete`, async () => {
        await held
        return HttpResponse.json({ message: '잠시 뒤 다시 시도해 주세요' }, { status: 500 })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-1')
  await user.click(screen.getByTestId('mail-todo-complete-1'))
  await waitFor(() => expect(screen.getByTestId('mail-todo-complete-1')).toBeDisabled())
  expect(screen.getByTestId('mail-todo-dismiss-1')).toBeDisabled()
  expect(screen.getByTestId('mail-todo-accept-1')).toBeDisabled()
  expect(screen.getByTestId('mail-todo-complete-2')).toBeEnabled()
  release()
  await waitFor(() => expect(screen.getByTestId('mail-todo-complete-1')).toBeEnabled())
})

test('제안이 없으면 빈 상태', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([])))],
  })
  const empty = await screen.findByTestId('mail-todo-empty')
  expect(empty).toHaveTextContent('새 할 일 제안 없음')
  expect(empty).toHaveTextContent('최근 14일 메일 기준')
})

test('「담은 할 일」 탭 — tab=accepted 로 ACCEPTED 를 받아 이슈 키 링크만 보이고 버튼은 없다', async () => {
  const statuses: string[] = []
  const accepted = [todo({ id: 5, status: 'ACCEPTED', issueKey: 'WP-12' })]
  const { user, location } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, ({ request }) => {
        const status = new URL(request.url).searchParams.get('status') ?? ''
        statuses.push(status)
        return HttpResponse.json(status === 'ACCEPTED' ? list(accepted, 2) : list(THREE, 2))
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-1')
  await user.click(screen.getByRole('tab', { name: /담은 할 일/ }))
  const card = await screen.findByTestId('mail-todo-card-5')
  expect(location()).toContain('tab=accepted')
  expect(statuses).toContain('ACCEPTED')
  expect(within(card).getByRole('link', { name: 'WP-12' })).toHaveAttribute('href', '/projects/WP/issues/12')
  expect(screen.queryByTestId('mail-todo-accept-5')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-todo-dismiss-5')).not.toBeInTheDocument()
  // 탭 숫자 — 제안 응답의 suggestedCount.
  expect(screen.getByRole('tab', { name: /제안/ })).toHaveTextContent('2')
})

test('담은 할 일이 없으면 빈 상태', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=accepted',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([])))],
  })
  expect(await screen.findByText('담은 할 일 없음')).toBeInTheDocument()
})

test('목록 조회 500 — 오류 상태와 다시 시도', async () => {
  let fail = true
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(list(THREE)))),
    ],
  })
  const retry = await screen.findByRole('button', { name: /다시 시도/ })
  fail = false
  await user.click(retry)
  expect(await screen.findByTestId('mail-todo-card-1')).toBeInTheDocument()
})

// ---- 담기 대화상자 ----

/** 프로젝트 목록 응답 — 대화상자는 key·name·viewerRole 만 쓴다. nonMember 키는 viewerRole null(ADMIN 이라 목록에만 보이는 비멤버 프로젝트). */
function projectsPage(keys: string[], nonMember: string[] = [], types: Record<string, ProjectType> = {}): PageResponse<ProjectResponse> {
  // types 에 적은 키만 그 종류(PERSONAL·OPEN), 나머지는 TEAM — 담기 창의 묶음을 본다(WP-2972).
  const content = keys.map(
    (key, i) => ({
      id: i + 1, key, name: `${key} 팀`, type: types[key] ?? 'TEAM',
      viewerRole: nonMember.includes(key) ? null : 'MEMBER',
    }) as ProjectResponse,
  )
  return { content, page: 0, size: 100, totalElements: content.length, totalPages: 1 }
}

/** 담기 화면 설정 — 제안 1건(마감 있음/없음 선택), 프로젝트 목록, accept 요청 본문 수집. */
function setupAccept({ keys = ['SALES', 'OPS'], defaultKey = 'SALES' as string | null, due = null as string | null, types, accept }: {
  keys?: string[]; defaultKey?: string | null; due?: string | null; types?: Record<string, ProjectType>; accept?: (body: unknown) => Response
} = {}) {
  let items = [todo({ id: 1, dueDate: due })]
  const bodies: unknown[] = []
  const screen = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json({ ...list(items), defaultProjectKey: defaultKey })),
      http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(keys, [], types))),
      http.post(`${API}/mail/todo-suggestions/:id/accept`, async ({ request }) => {
        const body = await request.json()
        bodies.push(body)
        if (accept) return accept(body) as never
        items = []
        return HttpResponse.json({ issueKey: 'OPS-3' })
      }),
    ],
  })
  return { ...screen, bodies }
}

/** 카드의 「담기」를 눌러 대화상자를 연다. */
async function openAccept(user: ReturnType<typeof setupAccept>['user']) {
  await user.click(await screen.findByTestId('mail-todo-accept-1'))
  return await screen.findByTestId('mail-todo-accept-dialog')
}

test('담기 — 제목·근거·담당·기본 프로젝트가 보이고, 고친 값만 담아 토스트·닫힘·목록 갱신', async () => {
  const { user, bodies } = setupAccept()
  const dialog = await openAccept(user)
  expect(within(dialog).getByText('할 일로 담기')).toBeInTheDocument()
  expect(dialog).toHaveTextContent('견적 요청 · 김지은')
  expect(within(dialog).getByTestId('mail-todo-accept-title')).toHaveValue('견적서 보내기')
  const evidence = within(dialog).getByTestId('mail-todo-accept-evidence')
  expect(evidence).toHaveTextContent('본문에 들어갈 근거')
  expect(evidence).toHaveTextContent('「금요일까지 견적서 부탁드립니다」')
  expect(evidence).toHaveTextContent('원본 메일 링크 포함')
  expect(within(dialog).getByTestId('mail-todo-accept-assignee')).toHaveTextContent('나 (Tester)')
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('SALES 팀 (SALES)'))

  const title = within(dialog).getByTestId('mail-todo-accept-title')
  await user.clear(title)
  await user.paste('견적서 보내기 v2')
  await user.click(within(dialog).getByTestId('mail-todo-accept-project'))
  await user.click(await screen.findByRole('option', { name: 'OPS 팀 (OPS)' }))
  fireEvent.change(within(dialog).getByTestId('mail-todo-accept-due'), { target: { value: '2026-12-10' } })
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))

  expect(await screen.findByText('OPS-3 에 담았습니다')).toBeInTheDocument()
  expect(bodies).toEqual([{ projectKey: 'OPS', title: '견적서 보내기 v2', dueDate: '2026-12-10' }])
  await waitFor(() => expect(screen.queryByTestId('mail-todo-accept-dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.queryByTestId('mail-todo-card-1')).not.toBeInTheDocument())
})

test('담기 — 아무것도 안 바꾸면 projectKey 만 보낸다', async () => {
  const { user, bodies } = setupAccept({ due: '2026-12-20' })
  const dialog = await openAccept(user)
  expect(within(dialog).getByTestId('mail-todo-accept-due')).toHaveValue('2026-12-20')
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  await waitFor(() => expect(bodies).toEqual([{ projectKey: 'SALES' }]))
})

test('담기 — 마감을 비우면 clearDueDate', async () => {
  const { user, bodies } = setupAccept({ due: '2026-12-20' })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  fireEvent.change(within(dialog).getByTestId('mail-todo-accept-due'), { target: { value: '' } })
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  await waitFor(() => expect(bodies).toEqual([{ projectKey: 'SALES', clearDueDate: true }]))
})

test('담기 — 기본 프로젝트가 없으면 첫 프로젝트가 선택된다', async () => {
  const { user } = setupAccept({ defaultKey: null, keys: ['OPS', 'SALES'] })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('OPS 팀 (OPS)'))
})

/** 열린 프로젝트 목록에서 제목이 label 인 묶음의 항목 글자들. */
function groupOptions(label: string): (string | null)[] {
  const group = screen.getByText(label).closest('[role="group"]') as HTMLElement
  return within(group).getAllByRole('option').map((o) => o.textContent)
}

test('담기 — 개인 프로젝트가 맨 위 「개인」, 그 아래 「팀」, 접수함은 「팀」이 아닌 「접수함」 묶음 (WP-2972·WP-1157)', async () => {
  const { user } = setupAccept({ keys: ['SALES', 'INBOX', 'ME', 'OPS'], types: { ME: 'PERSONAL', INBOX: 'OPEN' } })
  const dialog = await openAccept(user)
  await user.click(within(dialog).getByTestId('mail-todo-accept-project'))
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['ME 팀 (ME)', 'SALES 팀 (SALES)', 'OPS 팀 (OPS)', 'INBOX 팀 (INBOX)'])
  expect(groupOptions('개인')).toEqual(['ME 팀 (ME)'])
  expect(groupOptions('팀')).toEqual(['SALES 팀 (SALES)', 'OPS 팀 (OPS)'])
  expect(groupOptions('접수함')).toEqual(['INBOX 팀 (INBOX)'])
})

test('담기 — 개인 프로젝트가 없으면 묶음 제목 없이 목록만 (WP-2972)', async () => {
  const { user } = setupAccept()
  const dialog = await openAccept(user)
  await user.click(within(dialog).getByTestId('mail-todo-accept-project'))
  expect(screen.getAllByRole('option')).toHaveLength(2)
  expect(screen.queryAllByRole('group')).toHaveLength(0)
  expect(screen.queryByText('개인')).toBeNull()
})

test('담기 — 기본 프로젝트가 없으면 맨 위 개인 프로젝트가 선택된다 (WP-2972)', async () => {
  const { user } = setupAccept({ defaultKey: null, keys: ['OPS', 'ME'], types: { ME: 'PERSONAL' } })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('ME 팀 (ME)'))
})

test('담기 — 기본 프로젝트가 팀 프로젝트면 개인이 맨 위여도 기본 프로젝트가 선택된다 (WP-2972)', async () => {
  const { user } = setupAccept({ defaultKey: 'OPS', keys: ['OPS', 'ME'], types: { ME: 'PERSONAL' } })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('OPS 팀 (OPS)'))
})

test('담기 — 프로젝트가 하나도 없으면 안내하고 담기는 비활성', async () => {
  const { user } = setupAccept({ keys: [] })
  const dialog = await openAccept(user)
  expect(await within(dialog).findByTestId('mail-todo-accept-no-project')).toHaveTextContent('담을 프로젝트가 없습니다')
  expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeDisabled()
})

test('담기 — 제목이 공백이면 담기는 비활성', async () => {
  const { user } = setupAccept()
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  fireEvent.change(within(dialog).getByTestId('mail-todo-accept-title'), { target: { value: '   ' } })
  expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeDisabled()
})

test('담기 400 — 서버 문구 토스트, 대화상자는 열린 채 입력값 유지', async () => {
  const message = '내가 멤버인 프로젝트에만 할 일을 담을 수 있습니다. 다른 프로젝트를 골라 주세요: OPS'
  const { user } = setupAccept({ accept: () => HttpResponse.json({ message }, { status: 400 }) as Response })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  fireEvent.change(within(dialog).getByTestId('mail-todo-accept-title'), { target: { value: '고친 제목' } })
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-accept-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-accept-title')).toHaveValue('고친 제목')
})

test('담기 409 — 서버 문구 토스트, 대화상자 닫힘, 목록 다시 받음', async () => {
  const message = '이미 처리된 제안입니다'
  const { user } = setupAccept({ accept: () => HttpResponse.json({ message }, { status: 409 }) as Response })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  expect(await screen.findByText(message)).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-todo-accept-dialog')).not.toBeInTheDocument())
})

test('담기 409 — 제안 목록을 다시 받는다', async () => {
  let listCalls = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => {
        listCalls += 1
        return HttpResponse.json(list(listCalls > 1 ? [] : [todo({ id: 1 })]))
      }),
      http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['SALES']))),
      http.post(`${API}/mail/todo-suggestions/:id/accept`, () => HttpResponse.json({ message: '이미 처리된 제안입니다' }, { status: 409 })),
    ],
  })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-card-1')).not.toBeInTheDocument())
  expect(listCalls).toBeGreaterThan(1)
})

test('담기 — 프로젝트 목록 조회 실패 시 안내와 다시 시도', async () => {
  let fail = true
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([todo({ id: 1 })]))),
      http.get(`${API}/projects`, () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(projectsPage(['SALES'])))),
    ],
  })
  const dialog = await openAccept(user)
  expect(await within(dialog).findByText('프로젝트를 불러오지 못했습니다')).toBeInTheDocument()
  fail = false
  await user.click(within(dialog).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('SALES 팀 (SALES)'))
  expect(within(dialog).queryByTestId('mail-todo-accept-projects-error')).not.toBeInTheDocument()
})

test('담기 — 내가 멤버가 아닌 프로젝트(ADMIN 에게만 보이는)는 프로젝트 목록에 없다', async () => {
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json({ ...list([todo({ id: 1 })]), defaultProjectKey: 'ADM' })),
      http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['ADM', 'SALES', 'OPS'], ['ADM']))),
    ],
  })
  const dialog = await openAccept(user)
  // 기본 프로젝트가 비멤버면 고르지 않고 첫 멤버 프로젝트가 선택된다.
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('SALES 팀 (SALES)'))
  await user.click(within(dialog).getByTestId('mail-todo-accept-project'))
  expect(await screen.findByRole('option', { name: 'OPS 팀 (OPS)' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'ADM 팀 (ADM)' })).not.toBeInTheDocument()
})

test('담기 요청 중 취소하고 다른 제안을 열면, 앞 요청이 끝나도 새 대화상자는 열린 채다', async () => {
  let releaseFirst: () => void = () => {}
  const firstGate = new Promise<void>((r) => { releaseFirst = r })
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([todo({ id: 1 }), todo({ id: 2, title: '계약서 검토', messageId: 12 })]))),
      http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['SALES']))),
      http.post(`${API}/mail/todo-suggestions/:id/accept`, async () => {
        await firstGate
        return HttpResponse.json({ issueKey: 'SALES-9' })
      }),
    ],
  })
  const first = await openAccept(user)
  await waitFor(() => expect(within(first).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  await user.click(within(first).getByTestId('mail-todo-accept-submit'))
  await waitFor(() => expect(within(first).getByTestId('mail-todo-accept-submit')).toHaveTextContent('담는 중…'))
  await user.click(within(first).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-accept-dialog')).not.toBeInTheDocument())

  await user.click(screen.getByTestId('mail-todo-accept-2'))
  const second = await screen.findByTestId('mail-todo-accept-dialog')
  expect(within(second).getByTestId('mail-todo-accept-title')).toHaveValue('계약서 검토')
  releaseFirst()
  expect(await screen.findByText('SALES-9 에 담았습니다')).toBeInTheDocument()
  // 앞 제안(1)의 요청이 끝났어도 지금 열린 제안(2)의 대화상자는 닫히지 않는다.
  expect(screen.getByTestId('mail-todo-accept-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-accept-title')).toHaveValue('계약서 검토')
})

test('담기 요청 중 취소하고 같은 제안을 다시 열면 담기는 「담는 중…」으로 막혀 있다', async () => {
  let releaseFirst: () => void = () => {}
  const firstGate = new Promise<void>((r) => { releaseFirst = r })
  let calls = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([todo({ id: 1 })]))),
      http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['SALES']))),
      http.post(`${API}/mail/todo-suggestions/:id/accept`, async () => {
        calls += 1
        await firstGate
        return HttpResponse.json({ issueKey: 'SALES-9' })
      }),
    ],
  })
  const first = await openAccept(user)
  await waitFor(() => expect(within(first).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  await user.click(within(first).getByTestId('mail-todo-accept-submit'))
  await user.click(within(first).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-accept-dialog')).not.toBeInTheDocument())
  const again = await openAccept(user)
  const submit = within(again).getByTestId('mail-todo-accept-submit')
  expectBusyButton(submit)
  expect(submit).toHaveTextContent('담는 중…')
  await user.click(submit)
  releaseFirst()
  expect(await screen.findByText('SALES-9 에 담았습니다')).toBeInTheDocument()
  expect(calls).toBe(1)
})

test('담기 — viewerRole 이 없는 옛 응답은 viewerIsMember 로 거른다', async () => {
  const content = [
    { id: 1, key: 'ADM', name: 'ADM 팀', viewerIsMember: false },
    { id: 2, key: 'SALES', name: 'SALES 팀', viewerIsMember: true },
  ] as ProjectResponse[]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json({ ...list([todo({ id: 1 })]), defaultProjectKey: 'ADM' })),
      http.get(`${API}/projects`, () => HttpResponse.json({ content, page: 0, size: 100, totalElements: 2, totalPages: 1 })),
    ],
  })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-project')).toHaveTextContent('SALES 팀 (SALES)'))
  await user.click(within(dialog).getByTestId('mail-todo-accept-project'))
  expect(await screen.findByRole('option', { name: 'SALES 팀 (SALES)' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'ADM 팀 (ADM)' })).not.toBeInTheDocument()
})

// ---- 완료 탭·지연 배지(WP-2394) ----

/** 자동 완료된 회신 대기 한 건. */
const autoDone = (overrides: Partial<MailTodoSuggestion> = {}) =>
  todo({
    id: 7, kind: 'AWAITING_REPLY', status: 'ACCEPTED', title: '견적 회신 받기', issueKey: 'WP-12',
    autoCompletedAt: '2026-12-03T05:00:00Z', replyExcerpt: '검토 후 회신드립니다', replyMailUrl: '/mail/1?messageId=99', undoable: true,
    ...overrides,
  })

test('완료 탭은 자동 완료 카드와 근거를 보인다', async () => {
  const statuses: string[] = []
  const { user, location } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, ({ request }) => {
        const status = new URL(request.url).searchParams.get('status') ?? ''
        statuses.push(status)
        return HttpResponse.json(status === 'DONE' ? list([autoDone()], 0, 0, 1) : list([], 0, 0, 1))
      }),
    ],
  })
  await user.click(await screen.findByRole('tab', { name: /완료/ }))
  const card = await screen.findByTestId('mail-todo-done-card-7')
  expect(location()).toContain('tab=done')
  expect(statuses).toContain('DONE')
  expect(screen.getByTestId('mail-todo-done-head')).toHaveTextContent('확인할 것 1')
  expect(card).toHaveTextContent('견적 회신 받기')
  // 자동 완료는 AI 판정 — AI 판단 신호 배지(스크린리더용 「AI」 표식 포함)로 보인다
  expect(within(card).getByTestId('mail-todo-auto-badge-7')).toHaveTextContent('AI 자동 완료')
  expect(card).toHaveTextContent('받은 답장: 「검토 후 회신드립니다」')
  expect(within(card).getByTestId('mail-todo-reply-link-7')).toHaveAttribute('href', '/mail/1?messageId=99')
  expect(within(card).getByRole('link', { name: 'WP-12' })).toHaveAttribute('href', '/projects/WP/issues/12')
  expect(screen.getByRole('tab', { name: /완료/ })).toHaveTextContent('1')
})

test('되돌리기를 누르면 undo-complete 를 부르고 토스트가 뜬다', async () => {
  let undone = 0
  let items = [autoDone()]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(items))),
      http.post(`${API}/mail/todo-suggestions/:id/undo-complete`, ({ params }) => {
        expect(params.id).toBe('7')
        undone += 1
        items = []
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-undo-7'))
  expect(await screen.findByText('이슈를 다시 열었습니다')).toBeInTheDocument()
  expect(undone).toBe(1)
  await waitFor(() => expect(screen.queryByTestId('mail-todo-done-card-7')).not.toBeInTheDocument())
})

test('되돌리기 409 — 서버 문구 토스트', async () => {
  const message = '이미 상태가 바뀌어 되돌릴 수 없습니다'
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([autoDone()]))),
      http.post(`${API}/mail/todo-suggestions/:id/undo-complete`, () => HttpResponse.json({ message }, { status: 409 })),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-undo-7'))
  expect(await screen.findByText(message)).toBeInTheDocument()
})

test('undoable 이 false 면 되돌리기가 없다', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([autoDone({ undoable: false })])))],
  })
  await screen.findByTestId('mail-todo-done-card-7')
  expect(screen.queryByTestId('mail-todo-undo-7')).not.toBeInTheDocument()
})

test('지연된 회신 대기 카드에 지연 배지', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=accepted',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () =>
        HttpResponse.json(list([todo({ id: 8, kind: 'AWAITING_REPLY', status: 'ACCEPTED', issueKey: 'WP-13', delayed: true }), todo({ id: 9, status: 'ACCEPTED', issueKey: 'WP-14' })])),
      ),
    ],
  })
  expect(await screen.findByTestId('mail-todo-delayed-8')).toHaveTextContent('지연')
  expect(screen.queryByTestId('mail-todo-delayed-9')).not.toBeInTheDocument()
})

test('완료 탭 빈 상태', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([])))],
  })
  expect(await screen.findByText('완료된 할 일 없음')).toBeInTheDocument()
})

test('세 탭의 건수가 탭을 열기 전부터 보이고 다른 탭 목록은 열기 전에 받지 않는다', async () => {
  const statuses: (string | null)[] = []
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, ({ request }) => {
        const status = new URL(request.url).searchParams.get('status')
        // 건수는 제안 응답(suggestedCount·acceptedCount·doneCount)에서 오고, 다른 탭 목록은 그 탭을 열 때만 받는다.
        statuses.push(status)
        return HttpResponse.json(list(THREE, 3, 3, 2))
      }),
    ],
  })
  await screen.findByTestId('mail-todo-card-1')
  await waitFor(() => expect(screen.getByRole('tab', { name: /완료/ })).toHaveTextContent('완료 2'))
  expect(screen.getByRole('tab', { name: /담은 할 일/ })).toHaveTextContent('담은 할 일 3')
  expect(screen.getByRole('tab', { name: /제안/ })).toHaveTextContent('제안 3')
  expect(statuses).toEqual(['SUGGESTED'])
})

test('근거 답장 인용이 없으면 「받은 답장:」 없이 시각과 이슈 키만 보인다', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([autoDone({ replyExcerpt: null, replyMailUrl: null })])))],
  })
  const card = await screen.findByTestId('mail-todo-done-card-7')
  expect(card).not.toHaveTextContent('받은 답장')
  expect(card).toHaveTextContent('WP-12')
})

// ---- 완료된 듯 확인 카드(WP-2395) ----

/** 「완료된 듯」 판정이 붙은 이슈 연결 제안 한 건. */
const likely = (overrides: Partial<MailTodoSuggestion> = {}) =>
  todo({
    id: 21, status: 'ACCEPTED', title: '견적서 보내기', issueKey: 'WP-30',
    likelyDoneKind: 'DONE', likelyDoneAt: '2026-12-04T05:00:00Z', likelyDoneExcerpt: '견적서 첨부해 보냅니다', likelyDoneMailUrl: '/mail/1?messageId=77',
    ...overrides,
  })

test('완료 탭 — 완료된 듯 카드에 배지·보낸 회신 인용·이슈 키와 두 버튼', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([likely()], 0, 0, 1)))],
  })
  const card = await screen.findByTestId('mail-todo-likely-card-21')
  expect(within(card).getByTestId('mail-todo-likely-badge-21')).toHaveTextContent('완료된 듯')
  expect(card).toHaveTextContent('보낸 회신: 「견적서 첨부해 보냅니다」')
  expect(within(card).getByTestId('mail-todo-likely-link-21')).toHaveAttribute('href', '/mail/1?messageId=77')
  expect(within(card).getByRole('link', { name: 'WP-30' })).toHaveAttribute('href', '/projects/WP/issues/30')
  expect(within(card).getByTestId('mail-todo-keep-21')).toHaveTextContent('아직 남음')
  expect(within(card).getByTestId('mail-todo-confirm-21')).toHaveTextContent('완료 확정')
})

test('취소된 듯·동료 처리 배지 문구와 받은 메일 머리', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () =>
        HttpResponse.json(list([likely({ id: 22, likelyDoneKind: 'CANCELED' }), likely({ id: 23, likelyDoneKind: 'DONE_BY_OTHER' })], 0, 0, 2))),
    ],
  })
  const canceled = await screen.findByTestId('mail-todo-likely-badge-22')
  expect(canceled).toHaveTextContent('AI 취소된 듯')
  expect(screen.getByTestId('mail-todo-likely-badge-23')).toHaveTextContent('AI 완료된 듯(동료 처리)')
  expect(screen.getByTestId('mail-todo-likely-card-22')).toHaveTextContent('받은 메일: 「견적서 첨부해 보냅니다」')
})

test('완료 확정 → POST confirm-done 1회 · 토스트 · 목록 다시 받음', async () => {
  let confirmed = 0
  let gets = 0
  let items = [likely()]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => { gets += 1; return HttpResponse.json(list(items)) }),
      http.post(`${API}/mail/todo-suggestions/:id/confirm-done`, ({ params }) => {
        expect(params.id).toBe('21')
        confirmed += 1
        items = []
        return HttpResponse.json({ closed: true })
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-confirm-21'))
  expect(await screen.findByText('이슈를 닫았습니다')).toBeInTheDocument()
  expect(confirmed).toBe(1)
  await waitFor(() => expect(screen.queryByTestId('mail-todo-likely-card-21')).not.toBeInTheDocument())
  expect(gets).toBeGreaterThan(2)
})

test('취소된 듯 → 확정 단추가 「취소로 닫기」, 누르면 confirm-done 1회 · 「이슈를 취소로 닫았습니다」 토스트(리뷰 후속)', async () => {
  let confirmed = 0
  let items = [likely({ id: 22, likelyDoneKind: 'CANCELED' })]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(items))),
      http.post(`${API}/mail/todo-suggestions/:id/confirm-done`, ({ params }) => {
        expect(params.id).toBe('22')
        confirmed += 1
        items = []
        return HttpResponse.json({ closed: true })
      }),
    ],
  })
  const button = await screen.findByTestId('mail-todo-confirm-22')
  expect(button).toHaveTextContent('취소로 닫기')
  await user.click(button)
  expect(await screen.findByText('이슈를 취소로 닫았습니다')).toBeInTheDocument()
  expect(screen.queryByText('이슈를 닫았습니다')).not.toBeInTheDocument()
  expect(confirmed).toBe(1)
})

test('동료 처리 확정 단추는 「완료 확정」', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([likely({ id: 23, likelyDoneKind: 'DONE_BY_OTHER' })])))],
  })
  expect(await screen.findByTestId('mail-todo-confirm-23')).toHaveTextContent('완료 확정')
})

test('완료 확정 응답 closed=false → 「이미 닫힌 이슈라 표시만 지웠습니다」 토스트', async () => {
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([likely()]))),
      http.post(`${API}/mail/todo-suggestions/:id/confirm-done`, () => HttpResponse.json({ closed: false })),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-confirm-21'))
  expect(await screen.findByText('이미 닫힌 이슈라 표시만 지웠습니다')).toBeInTheDocument()
  expect(screen.queryByText('이슈를 닫았습니다')).not.toBeInTheDocument()
})

test('아직 남음 → POST keep-open · 토스트', async () => {
  let kept = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([likely()]))),
      http.post(`${API}/mail/todo-suggestions/:id/keep-open`, ({ params }) => {
        expect(params.id).toBe('21')
        kept += 1
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-keep-21'))
  expect(await screen.findByText('담은 할 일로 돌려놓았습니다')).toBeInTheDocument()
  expect(kept).toBe(1)
})

test('confirm 409 → 실패 토스트와 목록 갱신', async () => {
  const message = '이미 상태가 바뀌어 확정할 수 없습니다'
  let gets = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => { gets += 1; return HttpResponse.json(list([likely()])) }),
      http.post(`${API}/mail/todo-suggestions/:id/confirm-done`, () => HttpResponse.json({ message }, { status: 409 })),
    ],
  })
  await screen.findByTestId('mail-todo-confirm-21')
  const before = gets
  await user.click(screen.getByTestId('mail-todo-confirm-21'))
  expect(await screen.findByText(message)).toBeInTheDocument()
  await waitFor(() => expect(gets).toBeGreaterThan(before))
})

test('confirm 404(회차 정리로 표시가 이미 지워짐) → 오류 토스트 없이 목록만 조용히 다시 받음(리뷰 후속)', async () => {
  let gets = 0
  let items = [likely()]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => { gets += 1; return HttpResponse.json(list(items)) }),
      http.post(`${API}/mail/todo-suggestions/:id/confirm-done`, () => {
        items = []
        return HttpResponse.json({ message: '할 일 제안을 찾을 수 없습니다' }, { status: 404 })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-confirm-21')
  const before = gets
  await user.click(screen.getByTestId('mail-todo-confirm-21'))
  await waitFor(() => expect(gets).toBeGreaterThan(before))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-likely-card-21')).not.toBeInTheDocument())
  expect(screen.queryByText('할 일 제안을 찾을 수 없습니다')).not.toBeInTheDocument()
  expect(screen.queryByText('완료로 확정하지 못했습니다')).not.toBeInTheDocument()
})

test('keep-open 404 → 오류 토스트 없이 목록만 조용히 다시 받음(리뷰 후속)', async () => {
  let gets = 0
  let items = [likely()]
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => { gets += 1; return HttpResponse.json(list(items)) }),
      http.post(`${API}/mail/todo-suggestions/:id/keep-open`, () => {
        items = []
        return HttpResponse.json({ message: '할 일 제안을 찾을 수 없습니다' }, { status: 404 })
      }),
    ],
  })
  await screen.findByTestId('mail-todo-keep-21')
  const before = gets
  await user.click(screen.getByTestId('mail-todo-keep-21'))
  await waitFor(() => expect(gets).toBeGreaterThan(before))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-likely-card-21')).not.toBeInTheDocument())
  expect(screen.queryByText('할 일 제안을 찾을 수 없습니다')).not.toBeInTheDocument()
  expect(screen.queryByText('되돌리지 못했습니다')).not.toBeInTheDocument()
})

test('완료된 듯 카드와 자동 완료 카드가 서버 순서대로 섞여 보임', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([autoDone(), likely()], 0, 0, 2)))],
  })
  await screen.findByTestId('mail-todo-likely-card-21')
  const ids = screen.getAllByTestId(/^mail-todo-(done|likely)-card-/).map((e) => e.getAttribute('data-testid'))
  expect(ids).toEqual(['mail-todo-done-card-7', 'mail-todo-likely-card-21'])
  expect(screen.getByTestId('mail-todo-done-head')).toHaveTextContent('확인할 것 2')
})

test('keep-open 409 → 실패 토스트 「되돌리지 못했습니다」와 목록 갱신', async () => {
  let gets = 0
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => { gets += 1; return HttpResponse.json(list([likely()])) }),
      http.post(`${API}/mail/todo-suggestions/:id/keep-open`, () => new HttpResponse(null, { status: 409 })),
    ],
  })
  await screen.findByTestId('mail-todo-keep-21')
  const before = gets
  await user.click(screen.getByTestId('mail-todo-keep-21'))
  expect(await screen.findByText('되돌리지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(gets).toBeGreaterThan(before))
})

test('자격증명 오류를 다시 시도하는 동안에도 안내·서버 문구·설정 링크가 남는다(WP-2578)', async () => {
  // 다시 부르면 데이터 없는 쿼리가 pending 으로 돌아가 스켈레톤으로 바뀌던 것 — 두 번째 요청을 붙잡아 응답 전 화면을 본다.
  const CRED_MSG = '메일 계정 비밀번호를 읽지 못했습니다 — 메일 계정 설정에서 비밀번호를 다시 입력해 주세요'
  let calls = 0
  const { promise: held, release } = gate()
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, async () => {
        calls += 1
        if (calls > 1) await held
        return HttpResponse.json({ message: CRED_MSG, errors: { code: 'MAIL_CREDENTIAL_UNREADABLE' } }, { status: 502 })
      }),
    ],
  })
  const err = await screen.findByTestId('mail-todo-error', {}, { timeout: 5000 })
  const before = calls
  await user.click(within(err).getByTestId('mail-todo-error-retry'))
  await waitFor(() => expect(calls).toBeGreaterThan(before))
  const during = screen.getByTestId('mail-todo-error')
  expect(during).toHaveTextContent(CRED_MSG)
  expect(within(during).getByRole('link', { name: '메일 계정 설정' })).toHaveAttribute('href', '/settings/mail')
  expect(screen.queryByTestId('mail-todo-loading')).not.toBeInTheDocument()
  release()
})

// ---- 「이미 완료」 완료 탭 묶음·담기 「완료로 담기」(WP-2973) ----

/** 사용자가 직접 완료로 옮긴 제안 한 건(이슈 없음). */
const completed = (overrides: Partial<MailTodoSuggestion> = {}) =>
  todo({ id: 21, status: 'COMPLETED', title: '자료 전달', decidedAt: '2026-12-10T04:20:00Z', ...overrides })

test('완료 탭 — 「확인할 것」 과 「직접 완료」 두 묶음으로 나뉘고, 직접 완료 카드에 배지·보낸 사람·메일 제목·처리 시각·이슈 키가 보인다', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, ({ request }) => {
        const status = new URL(request.url).searchParams.get('status') ?? ''
        return HttpResponse.json(status === 'DONE'
          ? list([autoDone(), completed({ id: 21 }), completed({ id: 22, title: '계약 확인', issueKey: 'P1-7' })], 0, 0, 3)
          : list([], 0, 0, 3))
      }),
    ],
  })
  expect(await screen.findByTestId('mail-todo-done-head')).toHaveTextContent('확인할 것 1')
  expect(screen.getByTestId('mail-todo-completed-head')).toHaveTextContent('직접 완료 2')
  expect(screen.getByTestId('mail-todo-done-card-7')).toBeInTheDocument()

  const card = screen.getByTestId('mail-todo-completed-21')
  expect(card).toHaveTextContent('자료 전달')
  expect(within(card).getByText('이미 완료')).toBeInTheDocument()
  expect(card).toHaveTextContent('김지은')
  expect(card).toHaveTextContent('견적 요청')
  expect(card).toHaveTextContent('처리 12월 10일')
  expect(card).not.toHaveTextContent('P1-7')

  const withIssue = screen.getByTestId('mail-todo-completed-22')
  expect(within(withIssue).getByRole('link', { name: 'P1-7' })).toHaveAttribute('href', '/projects/P1/issues/7')
  expect(within(card).getByTestId('mail-todo-reopen-21')).toHaveTextContent('되돌리기')
})

test('완료 탭 — 직접 완료만 있으면 「확인할 것」 제목은 없고 「직접 완료」 제목만 보인다', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([completed({ id: 21 }), completed({ id: 22 })], 0, 0, 2))),
    ],
  })
  expect(await screen.findByTestId('mail-todo-completed-head')).toHaveTextContent('직접 완료 2')
  expect(screen.queryByTestId('mail-todo-done-head')).not.toBeInTheDocument()
})

test('완료 탭 — 직접 완료 카드 「되돌리기」는 reopen 을 1회 부르고 응답이 ACCEPTED 면 「담은 할 일로 옮겼습니다」', async () => {
  const calls: string[] = []
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([completed({ id: 21, issueKey: 'P1-7' })], 0, 0, 1))),
      http.post(`${API}/mail/todo-suggestions/:id/reopen`, ({ params }) => {
        calls.push(`reopen ${params.id}`)
        return HttpResponse.json({ status: 'ACCEPTED' })
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-reopen-21'))
  expect(await screen.findByText('담은 할 일로 옮겼습니다')).toBeInTheDocument()
  expect(calls).toEqual(['reopen 21'])
})

test('완료 탭 — 직접 완료 카드 「되돌리기」 요청 중에는 그 단추가 비활성이다', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => { release = r })
  const { user } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=done',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([completed({ id: 21 })], 0, 0, 1))),
      http.post(`${API}/mail/todo-suggestions/:id/reopen`, async () => {
        await held
        return HttpResponse.json({ status: 'SUGGESTED' })
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-todo-reopen-21'))
  await waitFor(() => expect(screen.getByTestId('mail-todo-reopen-21')).toBeDisabled())
  release()
  expect(await screen.findByText('제안으로 되돌렸습니다')).toBeInTheDocument()
})

test('담기 — 「완료로 담기」 체크박스는 담당 뒤·근거 앞에 설명과 함께 있고, 켜면 단추 이름이 「완료로 담기」, body 에 done: true, 토스트 「P1-9 를 완료로 담았습니다」', async () => {
  const { user, bodies } = setupAccept({ accept: () => HttpResponse.json({ issueKey: 'P1-9' }) as Response })
  const dialog = await openAccept(user)
  const box = within(dialog).getByTestId('mail-todo-accept-done')
  expect(dialog).toHaveTextContent('이미 끝낸 일 — 완료 상태 이슈로 만들고 「완료」 탭에 둡니다')
  const assignee = within(dialog).getByTestId('mail-todo-accept-assignee')
  const evidence = within(dialog).getByTestId('mail-todo-accept-evidence')
  expect(assignee.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(box.compareDocumentPosition(evidence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(box).toHaveAttribute('aria-checked', 'false')
  expect(within(dialog).getByTestId('mail-todo-accept-submit')).toHaveTextContent('담기')

  await user.click(box)
  const submit = within(dialog).getByTestId('mail-todo-accept-submit')
  expect(submit).toHaveTextContent('완료로 담기')
  await waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  expect(await screen.findByText('P1-9 를 완료로 담았습니다')).toBeInTheDocument()
  expect(bodies).toEqual([{ projectKey: 'SALES', done: true }])
})

test('담기 — 「완료로 담기」를 켰다 끄면 body 에 done 이 없고 단추는 「담기」, 토스트는 기존 문구', async () => {
  const { user, bodies } = setupAccept()
  const dialog = await openAccept(user)
  const box = within(dialog).getByTestId('mail-todo-accept-done')
  await user.click(box)
  await user.click(box)
  const submit = within(dialog).getByTestId('mail-todo-accept-submit')
  expect(submit).toHaveAccessibleName('담기')
  await waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  expect(await screen.findByText('OPS-3 에 담았습니다')).toBeInTheDocument()
  expect(bodies).toEqual([{ projectKey: 'SALES' }])
})

test('담기 — 「완료로 담기」가 409 TODO_CONFIRM_NOT_ALLOWED 면 서버 문구 토스트, 담기 창은 열린 채 입력값 유지', async () => {
  const message = '이 프로젝트에는 완료 상태가 없어 완료로 담지 못했습니다 — 다른 프로젝트를 고르거나 완료로 담기를 끄세요'
  const { user } = setupAccept({
    accept: () => HttpResponse.json({ message, errors: { code: 'TODO_CONFIRM_NOT_ALLOWED' } }, { status: 409 }) as Response,
  })
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  fireEvent.change(within(dialog).getByTestId('mail-todo-accept-title'), { target: { value: '고친 제목' } })
  await user.click(within(dialog).getByTestId('mail-todo-accept-done'))
  await user.click(within(dialog).getByTestId('mail-todo-accept-submit'))
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-accept-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('mail-todo-accept-title')).toHaveValue('고친 제목')
  expect(screen.getByTestId('mail-todo-accept-done')).toHaveAttribute('aria-checked', 'true')
})

test('담은 할 일 탭 — 이슈가 다시 열린 완료로 담기 행(status COMPLETED)도 일반 카드로 이슈 키 링크와 함께 보인다', async () => {
  renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos&tab=accepted',
    handlers: [
      http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list([todo({ id: 31, status: 'COMPLETED', issueKey: 'P1-7' })], 0, 1, 0))),
    ],
  })
  const card = await screen.findByTestId('mail-todo-card-31')
  expect(within(card).getByRole('link', { name: 'P1-7' })).toHaveAttribute('href', '/projects/P1/issues/7')
  expect(screen.queryByTestId('mail-todo-completed-31')).not.toBeInTheDocument()
})

// ---- 담기 제목 칸 Enter(WP-3427) ----

/** 담기 창을 열고 프로젝트가 정해질 때까지 기다린 뒤 제목 칸을 돌려준다. */
async function openAcceptTitle(user: ReturnType<typeof setupAccept>['user']) {
  const dialog = await openAccept(user)
  await waitFor(() => expect(within(dialog).getByTestId('mail-todo-accept-submit')).toBeEnabled())
  return within(dialog).getByTestId('mail-todo-accept-title')
}

test('담기 — 제목 칸 Enter 는 단추와 같은 payload 로 담는다', async () => {
  const { user, bodies } = setupAccept()
  fireEvent.keyDown(await openAcceptTitle(user), { key: 'Enter' })
  expect(await screen.findByText('OPS-3 에 담았습니다')).toBeInTheDocument()
  expect(bodies).toEqual([{ projectKey: 'SALES' }])
})

test('담기 — 같은 틱 Enter 두 번은 한 번만 담는다', async () => {
  const { user, bodies } = setupAccept()
  const input = await openAcceptTitle(user)
  pressEnterTwiceSameTick(input)
  await screen.findByText('OPS-3 에 담았습니다')
  await settle()
  expect(bodies).toHaveLength(1)
})

test('담기 — 빈 제목·한글 확정 Enter·마감 칸 Enter 는 담지 않는다', async () => {
  const { user, bodies } = setupAccept()
  const input = await openAcceptTitle(user)
  fireEvent.compositionStart(input)
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
  fireEvent.keyDown(screen.getByTestId('mail-todo-accept-due'), { key: 'Enter' })
  fireEvent.change(input, { target: { value: '  ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await settle()
  expect(bodies).toEqual([])
})

test('담기 — 4xx 로 실패하면 Enter 로 다시 담는다', async () => {
  const { user, bodies } = setupAccept({ accept: () => HttpResponse.json({ message: '담기 거절' }, { status: 400 }) as Response })
  const input = await openAcceptTitle(user)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(await screen.findByText('담기 거절')).toBeInTheDocument()
  await waitFor(() => expectReadyButton(screen.getByTestId('mail-todo-accept-submit')))
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(bodies).toHaveLength(2))
})

test('담기 — Esc 로 닫히는 애니메이션 중 남은 제목 칸 Enter 는 담지 않는다', async () => {
  keepClosingDialogContent()
  const { user, bodies } = setupAccept()
  const input = await openAcceptTitle(user)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.getByTestId('mail-todo-accept-dialog')).toHaveAttribute('data-state', 'closed')
  fireEvent.keyDown(input, { key: 'Enter' })
  await settle()
  expect(bodies).toEqual([])
})

test('탭을 한 번 누르면 방문 기록이 하나만 쌓여 뒤로 가기 한 번에 앞 탭으로 돌아온다(WP-3433)', async () => {
  const { location } = renderScreen(<MailTodoPage />, {
    path: '/mail/1?folder=todos',
    handlers: [http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json(list(THREE)))],
  })
  await screen.findByTestId('mail-todo-card-1')
  const start = currentHistoryIdx()!
  pressTab(screen.getByRole('tab', { name: /담은 할 일/ }))
  await waitFor(() => expect(location()).toBe('/mail/1?folder=todos&tab=accepted'))
  expect(currentHistoryIdx()).toBe(start + 1)

  // goBack 은 history.back() 뒤 settleHistory() 까지 기다린다.
  await goBack()
  await waitFor(() => expect(location()).toBe('/mail/1?folder=todos'))
  expect(screen.getByRole('tab', { name: /제안/ })).toHaveAttribute('aria-selected', 'true')
})

test('담기 — 담는 동안 칸·체크를 잠그고 단추는 초점을 지킨다, 실패하면 풀린다', async () => {
  const gate = createGate()
  const { user } = setupAccept({
    accept: () => gate.opened.then(() => HttpResponse.json({ message: '담기 거절' }, { status: 400 })) as unknown as Response,
  })
  const input = await openAcceptTitle(user)
  const submit = screen.getByTestId('mail-todo-accept-submit')
  await user.click(submit)
  expectBusyButton(submit)
  expect(input).toHaveAttribute('readonly')
  expect(screen.getByTestId('mail-todo-accept-due')).toHaveAttribute('readonly')
  expect(screen.getByTestId('mail-todo-accept-project')).toHaveAttribute('aria-disabled', 'true')
  const done = screen.getByTestId('mail-todo-accept-done')
  await user.click(done)
  expect(done).not.toBeChecked()
  submit.focus()
  gate.release()
  await waitFor(() => expectReadyButton(submit))
  expect(submit).toHaveFocus()
  expect(input).not.toHaveAttribute('readonly')
})
