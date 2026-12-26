// 새 이슈 창과 도움말·상단 검색(WP-3640) — 「?」·🔍 를 써도 적던 내용이 남고, 도움말과는 나란히(모달이 아닌 창으로) 쓴다.
// 패널 배치(창 오른쪽 끝 ≤ 도움말 왼쪽 끝)는 jsdom 이 못 재 E2E(issue-create-help.spec, @layout)가 본다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AIAssistantProvider, useOptionalAssistant } from '@/components/ai/AIAssistantContext'
import { HelpPanelProvider } from '@/components/help/HelpPanelContext'
import { HelpTrigger } from '@/components/help/HelpTrigger'
import { SearchTrigger } from '@/components/search/SearchTrigger'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { memberKeys } from '@/hooks/queries/useProjectMembers'
import { projectKeys } from '@/hooks/queries/useProjects'
import { IssueCreateDialog } from '@/pages/projects/components/IssueCreateDialog'
import { createDialogHandlers, fillIssueDraft } from '@/test/kits/projects/issueCreateDialogScreen'
import { editorOf } from '@/test/kits/richEditor'
import { emptySearchHandlers } from '@/test/msw/searchHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'

// 「?」에 마우스가 오면 패널 본체를 미리 받는다 — 여기서는 패널을 그리지 않아 끊는다(HelpTrigger.test 와 같다).
vi.mock('@/components/help/helpPanelLoader', () => ({ preloadHelpPanel: () => Promise.resolve() }))

const KEY = 'WP'
const API = '/api/v1'

/** 만들기 창과 검색 팔레트 「전체」 탭이 부르는 조회 — 멘션 후보 한 명. */
const handlers = () => [
  http.get(`${API}/projects/${KEY}/members`, () => HttpResponse.json([{ userId: 7, username: 'kim', name: '김개발', kind: 'HUMAN' }])),
  ...createDialogHandlers(KEY),
  ...emptySearchHandlers(),
]

beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

/** 상단 틀(TopCenterSlot)처럼 모달의 body 차단 밖(pointer-events-auto)에 둔 단추와 만들기 창. */
function Shell() {
  const [open, setOpen] = useState(true)
  return (
    <HelpPanelProvider>
      <div style={{ pointerEvents: 'auto' }}>
        <SearchTrigger />
        <HelpTrigger />
      </div>
      <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} />
    </HelpPanelProvider>
  )
}

/** 프로젝트 고르기 창(사람 카드 「일 맡기기」 등) — 「일 맡기기」 단추로 연다. */
function PickingShell() {
  const [open, setOpen] = useState(false)
  return (
    <HelpPanelProvider>
      <div style={{ pointerEvents: 'auto' }}>
        <HelpTrigger />
      </div>
      <button type="button" onClick={() => setOpen(true)}>일 맡기기</button>
      <IssueCreateDialog selectProject projectKey={KEY} open={open} onOpenChange={setOpen} />
    </HelpPanelProvider>
  )
}

/** Radix 는 바깥 누름 리스너를 다음 태스크에 건다 — 그 전에 누르면 닫히지 않는 것처럼 거짓 통과한다. */
const listenersReady = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

/** 창을 띄우고 제목·본문을 넣는다. */
async function openFilled() {
  const view = renderScreen(<Shell />, { path: `/projects/${KEY}`, handlers: handlers() })
  return { ...view, ...(await fill()) }
}

/** 열린 창의 제목·본문을 채운다. */
async function fill() {
  const filled = await fillIssueDraft()
  await listenersReady()
  return filled
}

const dialog = () => screen.getByRole('dialog', { name: '새 이슈' })
const helpButton = () => screen.getByTestId('help-toggle')
const discardDialog = () => screen.queryByTestId('issue-create-discard-dialog')

/** 제목 칸이 같은 DOM 노드이고(다시 마운트되지 않음) 제목·본문이 남았다. */
function expectKept(title: HTMLInputElement, body: HTMLElement) {
  expect(document.getElementById('issue-title')).toBe(title)
  expect(title).toHaveValue('적던 제목')
  expect(screen.getByTestId('issue-body')).toBe(body)
  expect(editorOf(body).state.doc.textContent).toBe('적던 본문')
}

describe('새 이슈 창과 도움말·검색', () => {
  it('「?」로 도움말을 열고 닫아도 버림 확인 없이 내용이 남고, 열린 동안에만 모달이 아니다', async () => {
    const { user, title, body } = await openFilled()
    expect(dialog()).toHaveAttribute('aria-modal', 'true')

    await user.click(helpButton())
    expect(helpButton()).toHaveAttribute('aria-pressed', 'true')
    expect(dialog()).not.toHaveAttribute('aria-modal')
    expect(discardDialog()).not.toBeInTheDocument()
    expectKept(title, body)

    await user.click(helpButton())
    expect(helpButton()).toHaveAttribute('aria-pressed', 'false')
    expect(dialog()).toHaveAttribute('aria-modal', 'true')
    expect(discardDialog()).not.toBeInTheDocument()
    expectKept(title, body)
  })

  it('검색을 열고 Esc 로 닫아도 확인 창 없이 내용이 남는다', async () => {
    const { user, title, body } = await openFilled()
    await user.click(screen.getByTestId('global-search-toggle'))
    await screen.findByTestId('global-search-input')
    await listenersReady()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('global-search')).not.toBeInTheDocument())
    expect(discardDialog()).not.toBeInTheDocument()
    expectKept(title, body)
  })

  it('흐린 막을 누르면 버림 확인이 뜨고, 「계속 작성」이면 내용이 남는다', async () => {
    const { user, title, body } = await openFilled()
    await user.click(screen.getByTestId('ai-aware-dialog-overlay'))
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-create-discard-keep'))
    await waitFor(() => expect(discardDialog()).not.toBeInTheDocument())
    expectKept(title, body)
  })

  it('본문 칸의 Esc 는 멘션 팝업만 닫고, 다음 Esc 가 닫기 요청이다', async () => {
    const { queryClient, body } = await openFilled()
    await waitFor(() => expect(queryClient.getQueryData(memberKeys.all(KEY))).toBeDefined())
    await act(async () => {
      editorOf(body).commands.focus('end')
      editorOf(body).commands.insertContent(' @김')
    })
    await waitFor(() => expect(screen.getByTestId('chat-mention-popover')).toBeVisible())
    act(() => {
      fireEvent.keyDown(body, { key: 'Escape' })
    })
    expect(dialog()).toBeInTheDocument()
    expect(discardDialog()).not.toBeInTheDocument()
    act(() => {
      fireEvent.keyDown(body, { key: 'Escape' })
    })
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
  })
})

describe('프로젝트를 고르는 새 이슈 창과 도움말', () => {
  const projectList = () =>
    HttpResponse.json({ content: [createProject({ key: KEY })], page: 0, size: 100, totalElements: 1, totalPages: 1 })

  /** 「?」를 열고 닫는 동안 창이 다시 붙지 않고 적던 내용이 남는다. */
  async function toggleHelpKeeps(user: ReturnType<typeof renderScreen>['user'], title: HTMLInputElement, body: HTMLElement) {
    expect(screen.getByTestId('ai-aware-dialog-overlay')).toBeInTheDocument()
    await user.click(helpButton())
    expect(helpButton()).toHaveAttribute('aria-pressed', 'true')
    expect(dialog()).not.toHaveAttribute('aria-modal')
    expectKept(title, body)
    await user.click(helpButton())
    expect(helpButton()).toHaveAttribute('aria-pressed', 'false')
    expect(dialog()).toHaveAttribute('aria-modal', 'true')
    expectKept(title, body)
    expect(discardDialog()).not.toBeInTheDocument()
  }

  it('목록이 늦게 와 안내 창을 거쳐도 도움말을 여닫는 동안 내용이 남는다', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { user } = renderScreen(<PickingShell />, {
      path: `/projects/${KEY}`,
      handlers: [http.get(`${API}/projects`, async () => { await gate; return projectList() }), ...handlers()],
    })
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    expect(await screen.findByTestId('issue-create-project-pending')).toHaveAttribute('aria-modal', 'true')
    release()
    const { title, body } = await fill()
    expect(screen.queryByTestId('issue-create-project-pending')).not.toBeInTheDocument()
    // 안내 창에서 폼으로 넘어가도 초점은 창 안에 있다.
    expect(dialog()).toContainElement(document.activeElement as HTMLElement)
    await toggleHelpKeeps(user, title, body)
  })

  it('목록이 이미 있으면 바로 폼이 열리고 도움말을 여닫아도 내용이 남는다', async () => {
    const { user, queryClient } = renderScreen(<PickingShell />, {
      path: `/projects/${KEY}`,
      handlers: [http.get(`${API}/projects`, projectList), ...handlers()],
    })
    await waitFor(() => expect(queryClient.getQueryData(projectKeys.listAll())).toBeDefined())
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    expect(screen.queryByTestId('issue-create-project-pending')).not.toBeInTheDocument()
    const { title, body } = await fill()
    await toggleHelpKeeps(user, title, body)
  })
})

/** AI 칩처럼 옆 패널을 여는 단추 — 모달의 body 차단 밖에 둔다. */
function AiChip() {
  const ai = useOptionalAssistant()
  return <button type="button" data-ai-panel style={{ pointerEvents: 'auto' }} onClick={() => ai?.open('side')}>AI 칩</button>
}

/** 모달 서랍(이슈 채팅) 안에서 연 새 이슈 창 — 사람 카드 「일 맡기기」의 경로. */
function InModalShell() {
  const [open, setOpen] = useState(false)
  return (
    <AIAssistantProvider hotkeysEnabled={false}>
      <HelpPanelProvider>
        <AiChip />
        <Sheet open>
          <SheetContent>
            <SheetTitle>이슈 채팅</SheetTitle>
            <SheetDescription>서랍</SheetDescription>
            <button type="button" onClick={() => setOpen(true)}>일 맡기기</button>
            <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} />
          </SheetContent>
        </Sheet>
      </HelpPanelProvider>
    </AIAssistantProvider>
  )
}

describe('모달 안에서 연 새 이슈 창과 AI 패널', () => {
  it('AI 칩으로 창이 다시 붙어도 적던 본문과 멘션 이름이 남는다', async () => {
    const { user, queryClient } = renderScreen(<InModalShell />, { path: `/projects/${KEY}`, handlers: handlers() })
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    const { body } = await fill()
    await waitFor(() => expect(queryClient.getQueryData(memberKeys.all(KEY))).toBeDefined())
    await act(async () => {
      editorOf(body).commands.insertContent([
        { type: 'text', text: ' ' },
        { type: 'mention', attrs: { id: '7', label: '김개발' } },
      ])
    })
    expect(dialog()).toHaveAttribute('aria-modal', 'true')

    await user.click(screen.getByText('AI 칩'))

    expect(dialog()).not.toHaveAttribute('aria-modal')
    expect(document.getElementById('issue-title')).toHaveValue('적던 제목')
    const next = screen.getByTestId('issue-body')
    expect(next).toHaveTextContent('적던 본문')
    expect(next).toHaveTextContent('@김개발')
    expect(discardDialog()).not.toBeInTheDocument()
  })
})

/** 화면 단추와 모달 서랍 안 단추가 창 하나를 함께 여는 셸 — 이슈 상세의 「일 맡기기」 호스트처럼. */
function SharedShell() {
  const [open, setOpen] = useState(false)
  const [drawer, setDrawer] = useState(false)
  return (
    <HelpPanelProvider>
      <button type="button" onClick={() => setOpen(true)}>화면에서 맡기기</button>
      <button type="button" onClick={() => setDrawer(true)}>서랍 열기</button>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent>
          <SheetTitle>이슈 채팅</SheetTitle>
          <SheetDescription>서랍</SheetDescription>
          <button type="button" onClick={() => setOpen(true)}>서랍에서 맡기기</button>
        </SheetContent>
      </Sheet>
      <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} />
    </HelpPanelProvider>
  )
}

describe('이미지를 올리는 중에 창이 다시 붙으면', () => {
  it('올리던 이미지를 잃었다고 알리고 「생성」이 다시 눌린다', async () => {
    let created = 0
    const { user } = renderScreen(<InModalShell />, {
      path: `/projects/${KEY}`,
      handlers: [
        // 끝나지 않는 업로드.
        http.post(`${API}/projects/${KEY}/issue-images`, () => new Promise<never>(() => {})),
        http.post(`${API}/projects/${KEY}/issues`, () => {
          created += 1
          return HttpResponse.json(createIssue({ number: 9 }), { status: 201 })
        }),
        ...handlers(),
      ],
    })
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    await fill()
    await user.upload(screen.getByTestId('issue-body-image-input'), new File(['x'], 'a.png', { type: 'image/png' }))
    const submit = screen.getByRole('button', { name: '생성' })
    await waitFor(() => expect(submit).toBeDisabled())

    await user.click(screen.getByText('AI 칩'))

    expect(await screen.findByText(/올리던 이미지가 빠졌습니다/)).toBeInTheDocument()
    expect(screen.getByTestId('issue-body')).toHaveTextContent('적던 본문')
    // 창 본체가 다시 붙어 단추도 새 노드다.
    const next = screen.getByRole('button', { name: '생성' })
    await waitFor(() => expect(next).toBeEnabled())
    await user.click(next)
    await waitFor(() => expect(created).toBe(1))
  })

  it('올리는 중이 아니면 다시 붙어도 알리지 않는다', async () => {
    const { user } = renderScreen(<InModalShell />, { path: `/projects/${KEY}`, handlers: handlers() })
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    await fill()
    await user.click(screen.getByText('AI 칩'))
    expect(dialog()).not.toHaveAttribute('aria-modal')
    expect(screen.queryByText(/올리던 이미지가 빠졌습니다/)).not.toBeInTheDocument()
  })
})

describe('버린 뒤 다시 연 새 이슈 창', () => {
  type User = ReturnType<typeof renderScreen>['user']

  const fromPage = (user: User) => user.click(screen.getByRole('button', { name: '화면에서 맡기기' }))

  async function fromDrawer(user: User) {
    await user.click(screen.getByRole('button', { name: '서랍 열기' }))
    await user.click(await screen.findByRole('button', { name: '서랍에서 맡기기' }))
  }

  /** 「취소」 → 「버리기」로 닫고, 서랍이 열려 있었으면 서랍도 닫는다. */
  async function discardAndClose(user: User) {
    await user.click(screen.getByRole('button', { name: '취소' }))
    await user.click(await screen.findByTestId('issue-create-discard-confirm'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 이슈' })).not.toBeInTheDocument())
    if (screen.queryByRole('dialog', { name: '이슈 채팅' })) await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  }

  it.each([
    ['화면에서 열어 버리고 서랍에서 다시', fromPage, fromDrawer],
    ['서랍에서 열어 버리고 화면에서 다시', fromDrawer, fromPage],
  ])('%s 열면 제목·본문이 비어 있다', async (_name, first, second) => {
    const { user } = renderScreen(<SharedShell />, { path: `/projects/${KEY}`, handlers: handlers() })
    await first(user)
    await fill()
    await discardAndClose(user)

    await second(user)
    const body = await screen.findByTestId('issue-body')
    expect(document.getElementById('issue-title')).toHaveValue('')
    expect(editorOf(body).state.doc.textContent).toBe('')
  })
})
