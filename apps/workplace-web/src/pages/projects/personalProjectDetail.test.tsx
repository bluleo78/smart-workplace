// 개인 프로젝트 전용 상세 화면 — 화면 테스트(WP-971, WP-1002 에서 PersonalProjectDetail 만 띄우게 바꿈).
// 뷰 토글·상세 모달(WP-1374)·메모 편집·채팅 서랍·URL(task·chat·필터·그룹) 상태·리다이렉트·빈/오류 상태·행 표시·요청 payload/쿼리 파라미터는
// 브라우저 없이 판정되므로 e2e/pages/projects/personal-project-detail.spec.ts 에서 옮겼다.
// 셸 배선·워크플로우 갔다 돌아오기(@wiring)·새로고침 유지(@platform, 이관한 것은 없다 — 새로고침은 브라우저 기능)·서랍 Esc 뒤 포커스 복원(jsdom 이 거짓 통과)·날짜 칸 키 입력(@input)·모달/서랍 기하와
// 스크롤·무한 로드·글자 변환(@layout)은 E2E 에 남는다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { notifTarget } from '@/components/home/notifTarget'
import { readIssueBodyDraftEntry } from '@/lib/issueBodyDraft'
import IssueDetailPage from '@/pages/projects/IssueDetailPage'
import { ProjectTabsLayout } from '@/pages/projects/tabs/ProjectTabsLayout'
import { settleHistory } from '@/test/history'
import { richEditorOf, setRichBody } from '@/test/kits/projects/issueDetailRef'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'
import type { IssueResponse } from '@/types/issue'
import type { IssueRecurrence } from '@/types/issueRecurrence'
import type { NotificationResponse } from '@/types/notification'
import type { UserSummary } from '@/types/user'

import { agentWorker, createAgentWork } from '../../../e2e/factories/agentWork.factory'
import { createChatMember, createChatMessage, createChatThread } from '../../../e2e/factories/chat.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createLabel, toLabelSummary } from '../../../e2e/factories/label.factory'
import { createMember, createProject } from '../../../e2e/factories/project.factory'
import { isAiDelegated } from './personal/aiDelegation'

// 데스크톱 폭·정밀 포인터(마우스) — 채팅 딥링크가 입력칸에 자동 포커스하는 조건(finePointerStore). 한 파일 = 뷰포트 하나.
mockViewport({ width: 1440, height: 900, pointer: 'fine' })

const KEY = 'PME'
const BASE = `/api/v1/projects/${KEY}`
const PROJECT = createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true })
const LABEL = toLabelSummary(createLabel({ id: 5, name: '긴급' }))

type Patch = { number: number; body: Record<string, unknown> }

type ApiOptions = {
  /** 목록 GET 이 실패를 돌려줄지 — 테스트가 도중에 바꿔 다시 시도를 본다. */
  failList?: { on: boolean }
  /** 목록에 붙일 다음 커서(더 받을 페이지가 남은 상태). */
  nextCursor?: string | null
  /** 프로젝트 유형 목록 — 빠른 추가가 TASK 를 찾는다. */
  types?: unknown[]
  /** 프로젝트 멤버 — 담당자 픽커가 부른다. */
  members?: unknown[]
  /** 작업의 반복(WP-989) — 없으면 GET 204. */
  recurrence?: IssueRecurrence | null
  /** PUT 반복이 돌려줄 오류(예: 409 쓸 수 있는 AI 비서 없음). */
  recurrencePutError?: { status: number; message: string }
  /** 반복 GET 이 500 을 돌려줄지 — 테스트가 도중에 꺼서 다시 시도를 본다. */
  failRecurrenceGet?: { on: boolean }
  /** 프로젝트 상태 목록 — 없으면 셸 기본(시드 4상태, id 1~4). 체크리스트 「상태」 묶음이 이를 따른다(WP-2971). */
  statuses?: unknown[]
  /** 상태 목록 응답을 이 promise 가 풀릴 때까지 늦춘다 — 상태 묶기가 목록을 기다리는지 본다(WP-2971 리뷰 후속). */
  statusesGate?: Promise<void>
  /** 상세의 내용 수정 권한(viewerCanEditContent) — 기본 true. 메모 편집 가능 여부를 가른다(WP-1374). */
  canEditContent?: boolean
  /** 다음 PATCH 들이 차례로 돌려줄 오류 상태(예: [500]) — 비면 정상 처리. 테스트가 저장 실패를 만든다. */
  patchFailures?: number[]
  /** 상세의 삭제 권한(viewerCanDelete) — 기본 true(WP-2036). */
  canDelete?: boolean
  /** 상세의 하위 작업 수(summary.childCount) — 기본 0. */
  childCount?: number
  /** DELETE 가 돌려줄 오류 — 없으면 204. */
  deleteError?: { status: number; message: string }
  /** DELETE 응답 지연(ms) — pending 구간을 만들어 연타를 본다. */
  deleteDelayMs?: number
}

/** 반복 응답 — 매주 월·수 08:30, 다음 실행 10/29(목) 08:30. */
function recurrenceOf(o: Partial<IssueRecurrence> = {}): IssueRecurrence {
  return {
    rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', time: '08:30', enabled: true, nextRunAt: '2026-10-28T23:30:00Z',
    consecutiveFailures: 0, lastRunAt: null, agentUserId: 9, agentName: 'AI 비서', ...o,
  }
}

/**
 * 개인 프로젝트 + 목록·단건·변경 API. 이슈는 메모리 db 에 두어 PATCH 가 재조회에도 반영된다(무효화 확인용).
 * 목록은 status·statusId 파라미터만 백엔드처럼 거른다. 서버 version 과 다른 version 이 오면 409 를 돌려준다(#611).
 */
function personalApi(issues: IssueResponse[] = [createIssue({ projectKey: KEY })], opts: ApiOptions = {}) {
  const db = new Map(issues.map((i) => [i.number, structuredClone(i)]))
  // 작업별 메모(본문) — PATCH { body } 가 바꾸고 재조회에 반영된다(WP-1374). 기본은 「서론은 짧게」.
  const bodies = new Map<number, string>()
  const detailOf = (it: IssueResponse) =>
    createIssueDetail({
      summary: { ...it, childCount: opts.childCount ?? it.childCount },
      body: bodies.get(it.number) ?? '서론은 짧게',
      viewerCanEditContent: opts.canEditContent ?? true,
      viewerCanDelete: opts.canDelete ?? true,
    })
  const searches: URLSearchParams[] = []
  const patches: Patch[] = []
  const posts: Record<string, unknown>[] = []
  const detailGets: number[] = []
  const deleteCalls: number[] = []
  const recurrencePuts: Record<string, unknown>[] = []
  let recurrenceDeletes = 0
  let recurrence = opts.recurrence ?? null
  const handlers = [
    // 반복(WP-989) — 상세를 열면 조회한다. 저장·끄기는 기록하고 메모리 값을 바꾼다.
    http.get(`${BASE}/issues/:num/recurrence`, () => {
      if (opts.failRecurrenceGet?.on) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      return recurrence ? HttpResponse.json(recurrence) : new HttpResponse(null, { status: 204 })
    }),
    http.put(`${BASE}/issues/:num/recurrence`, async ({ request }) => {
      const body = (await request.json()) as { rrule: string; time: string }
      recurrencePuts.push(body)
      if (opts.recurrencePutError) {
        return HttpResponse.json({ status: opts.recurrencePutError.status, message: opts.recurrencePutError.message }, { status: opts.recurrencePutError.status })
      }
      recurrence = recurrenceOf(body)
      return HttpResponse.json(recurrence)
    }),
    // 담당 AI 후보(WP-1314) — 내 AI 비서 하나(반복 응답의 agentUserId 9 와 같은 AI).
    http.get(`${BASE}/issues/:num/recurrence/agents`, () =>
      HttpResponse.json([{ id: 9, username: 'my-ai', name: 'AI 비서', personalAssistant: true }]),
    ),
    http.delete(`${BASE}/issues/:num/recurrence`, () => {
      recurrenceDeletes++
      recurrence = null
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(BASE, () => HttpResponse.json(PROJECT)),
    ...(opts.statuses
      ? [
          http.get(`${BASE}/statuses`, async () => {
            await opts.statusesGate
            return HttpResponse.json(opts.statuses)
          }),
        ]
      : []),
    http.get(`${BASE}/types`, () => HttpResponse.json(opts.types ?? [])),
    ...(opts.members ? [http.get(`${BASE}/members`, () => HttpResponse.json(opts.members))] : []),
    http.get(`${BASE}/issues`, ({ request }) => {
      const params = new URL(request.url).searchParams
      // searches 는 본 목록 쿼리만 기록한다 — AI 위임 상자 쿼리(aiDelegation=only, WP-2636)는 따로 본다.
      const ai = params.get('aiDelegation')
      if (ai !== 'only') searches.push(params)
      if (opts.failList?.on) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      const status = params.get('status')
      // 서버 aiDelegation 필터와 같은 기준(isAiDelegated)으로 상자·본 목록을 가른다.
      const all = [...db.values()].filter((i) => (ai === 'only' ? isAiDelegated(i) : ai === 'exclude' ? !isAiDelegated(i) : true))
      const statusIds = params.get('statusId')?.split(',').map(Number)
      const list = all
        .filter((i) => !status || status.split(',').includes(i.status))
        .filter((i) => !statusIds || statusIds.includes(i.statusId!))
      return HttpResponse.json(createIssueSearchResponse(list, opts.nextCursor ?? null))
    }),
    http.post(`${BASE}/issues`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      posts.push(body)
      return HttpResponse.json(createIssue({ projectKey: KEY, number: 50, title: String(body.title) }))
    }),
    http.get(`${BASE}/issues/:num`, ({ params }) => {
      const num = Number(params.num)
      detailGets.push(num)
      const it = db.get(num)
      if (!it) return HttpResponse.json({ message: 'not found' }, { status: 404 })
      return HttpResponse.json(detailOf(it))
    }),
    // 삭제(WP-2036) — 호출 횟수를 기록하고, 성공이면 메모리 db 에서 지운다.
    http.delete(`${BASE}/issues/:num`, async ({ params }) => {
      deleteCalls.push(Number(params.num))
      if (opts.deleteDelayMs) await delay(opts.deleteDelayMs)
      if (opts.deleteError) return HttpResponse.json({ status: opts.deleteError.status, message: opts.deleteError.message }, { status: opts.deleteError.status })
      db.delete(Number(params.num))
      return new HttpResponse(null, { status: 204 })
    }),
    // 풀페이지 이슈 화면이 리다이렉트 전에 구독자를 부른다.
    http.get(`${BASE}/issues/:num/watchers`, () => HttpResponse.json([])),
    http.patch(`${BASE}/issues/:num`, async ({ request, params }) => {
      const num = Number(params.num)
      const body = (await request.json()) as Record<string, unknown>
      patches.push({ number: num, body })
      const failure = opts.patchFailures?.shift()
      if (failure) return HttpResponse.json({ status: failure, message: '저장 실패' }, { status: failure })
      const it = db.get(num)!
      if (body.version !== undefined && body.version !== it.version) {
        return HttpResponse.json({ status: 409, message: '다른 사용자가 먼저 이 이슈를 수정했습니다' }, { status: 409 })
      }
      const { body: memo, ...fields } = body
      if (typeof memo === 'string') bodies.set(num, memo)
      Object.assign(it, fields, { version: (it.version ?? 0) + 1 })
      return HttpResponse.json(detailOf(it))
    }),
  ]
  return { handlers, db, bodies, searches, patches, posts, detailGets, deleteCalls, recurrencePuts, deletes: () => recurrenceDeletes }
}

/**
 * 개인 화면을 path 로 띄우고 waitFor testid 가 뜰 때까지 기다린다.
 * 새 이슈 창이 탭 레이아웃에 있어(WP-3640) 레이아웃째 띄운다 — 개인 프로젝트면 레이아웃이 PersonalProjectDetail 로 갈라진다.
 * 풀페이지 이슈 주소의 리다이렉트(#207)는 이슈 상세 화면이 하므로 그 라우트도 둔다 — 상세는 AI 패널 모드를 읽어 Provider 로 감싼다.
 */
async function open(path: string, api: ReturnType<typeof personalApi>, waitForTestId: string) {
  const view = renderScreen(
    <Routes>
      <Route path="/projects/:key" element={<ProjectTabsLayout />} />
      {/* 이슈 목록 고정 주소(WP-2085) — 개인 프로젝트 풀페이지 이슈 리다이렉트가 여기로 온다 */}
      <Route path="/projects/:key/issues" element={<ProjectTabsLayout />} />
      <Route
        path="/projects/:key/issues/:number"
        element={
          <AIAssistantProvider hotkeysEnabled={false}>
            <IssueDetailPage />
          </AIAssistantProvider>
        }
      />
    </Routes>,
    { path, handlers: [...api.handlers, ...shellHandlers] },
  )
  await screen.findByTestId(waitForTestId)
  return view
}

/** 주소의 쿼리 파라미터. */
const paramsOf = (location: string) => new URL(location, 'http://x').searchParams

/** 화면을 다시 띄우지 않고 쿼리만 바꾼다 — 필터를 켜고 끈 것과 같은 URL 변화. */
const goSearch = (search: string) =>
  act(() => {
    window.history.pushState({}, '', `/projects/${KEY}${search}`)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })

// WP-2638: 개인 프로젝트에는 워크플로우가 없다 — 머리줄에 진입 링크가 없다(데스크톱·모바일 아이콘 모두).
test('개인 프로젝트 머리줄에는 워크플로우 링크가 없다', async () => {
  await open(`/projects/${KEY}`, personalApi([createIssue({ projectKey: KEY, number: 1 })]), 'personal-task-row-1')
  expect(screen.queryByRole('link', { name: '워크플로우' })).not.toBeInTheDocument()
  expect(screen.queryByTitle('워크플로우')).not.toBeInTheDocument()
})

describe('뷰 토글·목록/보드 표시', () => {
  // 공유 툴바 setView 는 URL 을 필터+view+group 으로 다시 짠다 — list 는 기본값이라 view= 를 생략한다.
  // (작업 상세는 WP-1374 부터 모달이라 열린 채로는 툴바를 누를 수 없다 — 닫힌 상태에서 본다.)
  test('뷰 토글 → view=board 로 바뀌고, 체크리스트로 돌아오면 view= 가 없다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await user.click(screen.getByRole('button', { name: '보드' }))
    await waitFor(() => expect(paramsOf(location()).get('view')).toBe('board'))
    await user.click(screen.getByRole('button', { name: '체크리스트' }))
    await waitFor(() => expect(paramsOf(location()).has('view')).toBe(false))
  })

  // AI 위임 작업은 상자(WP-2636)로 빠지고 본 목록엔 내 할 일만 남는다 — 상자 행은 가장 급한 상태를 글자로 보인다.
  test('체크리스트는 위임 작업을 상자로, 내 할 일을 본 목록으로 나눠 그린다', async () => {
    const agent: UserSummary = { id: 99, username: 'ai', name: 'AI', kind: 'AGENT' }
    const api = personalApi([
      createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'IN_PROGRESS', assignees: [agent] }),
      createIssue({ projectKey: KEY, number: 2, title: '운동 계획', status: 'TODO', assignees: [] }),
      createIssue({
        projectKey: KEY, number: 4, title: '여행 예약', status: 'IN_PROGRESS', assignees: [agent],
        // 서버는 급한 순으로 내려준다(BLOCKED 가 WORKING 보다 앞) — 화면은 첫 항목을 쓴다.
        agentWork: [createAgentWork({ worker: agent, state: 'BLOCKED' }), createAgentWork({ worker: agent, state: 'WORKING' })],
      }),
    ])
    await open(`/projects/${KEY}`, api, 'personal-task-row-2')
    expect(screen.getByTestId('personal-task-row-2')).toHaveTextContent('운동 계획')
    expect(screen.queryByTestId('personal-task-row-1')).not.toBeInTheDocument()
    expect(await screen.findByTestId('ai-box-row-1')).toHaveTextContent('블로그 초안')
    expect(screen.getByTestId('ai-box-row-4')).toHaveTextContent('차단됨')
    expect(screen.getByTestId('personal-checklist')).not.toHaveTextContent('처리중')
  })

  // 개인 보드는 상태 3컬럼 — 취소 컬럼도 취소 카드도 없다.
  test('보드 뷰는 팀 리치카드를 상태 3컬럼으로 배치하고 CANCELED 컬럼·카드는 없다', async () => {
    // id 는 카드별로 달라야 한다 — 보드는 컬럼별 쿼리를 합칠 때 id 로 중복 제거한다(#875).
    const api = personalApi([
      createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일카드', status: 'TODO' }),
      createIssue({ id: 2, projectKey: KEY, number: 2, title: '진행카드', status: 'IN_PROGRESS' }),
      createIssue({ id: 3, projectKey: KEY, number: 3, title: '완료카드', status: 'DONE' }),
      createIssue({ id: 4, projectKey: KEY, number: 4, title: '취소카드', status: 'CANCELED' }),
    ])
    await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    await waitFor(() => expect(screen.getByTestId('board-col-1')).toHaveTextContent('할일카드'))
    await waitFor(() => expect(screen.getByTestId('board-col-2')).toHaveTextContent('진행카드'))
    await waitFor(() => expect(screen.getByTestId('board-col-3')).toHaveTextContent('완료카드'))
    expect(screen.queryByTestId('board-col-4')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-card-4')).not.toBeInTheDocument()
  })

  // WP-2971: 주인이면 개인 보드 컬럼 머리에 ⋯ 편집이 열리되, 범주 띠는 여전히 없다(취소 컬럼도 없다).
  test('보드 뷰는 주인에게 컬럼 ⋯ 편집을 열고 범주 띠는 그리지 않는다', async () => {
    const owner = createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' })
    const api = personalApi([createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일카드', status: 'TODO' })], { members: [owner] })
    await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    await waitFor(() => expect(screen.getByTestId('board-col-menu-1')).toBeInTheDocument())
    expect(screen.queryByTestId('board-col-4')).not.toBeInTheDocument()
    expect(document.querySelectorAll('[data-testid^="board-band-"]')).toHaveLength(0)
  })

  // 우선순위로 묶은 보드에서도 취소 이슈가 HIGH 레인으로 새지 않는다(개인 3컬럼 보드 규칙).
  // 그룹 보드는 스윔레인(WP-1021) — 열은 개인 보드 상태 열과 같은 3개(취소 열 없음).
  test('보드+우선순위 그룹 — 스윔레인 열은 취소 없는 3상태이고 CANCELED 이슈는 어떤 레인에도 없다', async () => {
    const api = personalApi([
      createIssue({ id: 1, projectKey: KEY, number: 1, title: '높음활성', status: 'TODO', priority: 'HIGH' }),
      createIssue({ id: 2, projectKey: KEY, number: 2, title: '높음취소', status: 'CANCELED', priority: 'HIGH' }),
      createIssue({ id: 3, projectKey: KEY, number: 3, title: '낮음완료', status: 'DONE', priority: 'LOW' }),
    ])
    await open(`/projects/${KEY}?view=board&group=priority`, api, 'issue-card-1')
    expect(screen.queryByTestId('issue-card-2')).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/^board-lane-head-\d+$/).map((h) => h.dataset.testid)).toEqual([
      'board-lane-head-1',
      'board-lane-head-2',
      'board-lane-head-3',
    ])
    expect(screen.queryByTestId('board-lane-HIGH-col-4')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('board-lane-HIGH-col-1')).getByTestId('issue-card-1')).toBeInTheDocument()
    expect(within(screen.getByTestId('board-lane-LOW-col-3')).getByTestId('issue-card-3')).toBeInTheDocument()
    // 취소 이슈는 레인 개수에도 들지 않는다. 이슈 없는 우선순위(중간)도 레인은 남는다(0건, 빈 칸).
    expect(screen.getByTestId('board-lane-count-HIGH')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('board-lane-count-MID')).toHaveTextContent(/^0$/)
    expect(screen.getByTestId('board-lane-MID-col-1')).toBeEmptyDOMElement()
  })

  // 우선순위는 막대(data-priority)로, 라벨은 칩으로, 지난 마감은 짧은 날짜 + 경고색으로 그린다. 문구 규칙은 personalDue 단위 테스트.
  test('행에 우선순위(막대)·라벨·지난 마감 짧은 텍스트(경고색)와 data-status 가 그려진다', async () => {
    const api = personalApi([
      createIssue({ projectKey: KEY, number: 1, title: '중요작업', status: 'IN_PROGRESS', priority: 'HIGH', dueDate: '2020-01-10', labels: [LABEL] }),
    ])
    await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    const row = screen.getByTestId('personal-task-row-1')
    expect(row).toHaveTextContent('중요작업')
    expect(row).toHaveTextContent('긴급')
    expect(row).toHaveAttribute('data-priority', 'HIGH')
    expect(row).not.toHaveTextContent('높음')
    expect(row).toHaveAttribute('data-status', 'IN_PROGRESS')
    expect(row.querySelector('span.text-destructive')).toHaveTextContent('2020. 1. 10')
  })

  // 행 안 순서(완료 토글 → 우선순위 막대)와 레이블 5개의 「칩 2개 + +3」 접기.
  test('행 순서는 완료 토글 다음 우선순위, 레이블 5개면 칩 2개와 +3', async () => {
    const labels = ['세금', '긴급', '가족', '병원', '보험'].map((name, i) => toLabelSummary(createLabel({ id: i + 1, name })))
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '레이블 많은 작업', labels })])
    await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    const flex = screen.getByTestId('personal-task-row-1').firstElementChild!
    const [first, second] = Array.from(flex.children)
    expect(first.getAttribute('data-testid')).toBe('personal-task-check-1')
    expect(second.getAttribute('data-testid')).not.toBe('personal-task-check-1')
    const chips = screen.getByTestId('personal-task-labels-1')
    expect(chips).toHaveTextContent('세금')
    expect(chips).toHaveTextContent('긴급')
    expect(chips).not.toHaveTextContent('가족')
    expect(chips).toHaveTextContent('+3')
  })

  // 첫 페이지 실패 → 오류 안내, 다시 시도 → 회복.
  test('첫 페이지 실패는 오류를 보이고 다시 시도로 회복한다', async () => {
    const failList = { on: true }
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '회복된 작업' })], { failList })
    const { user } = await open(`/projects/${KEY}`, api, 'personal-error')
    expect(screen.getByTestId('personal-error')).toHaveTextContent('작업을 불러오지 못했습니다')
    failList.on = false
    await user.click(screen.getByTestId('personal-error-retry'))
    expect(await screen.findByTestId('personal-task-row-1')).toHaveTextContent('회복된 작업')
    expect(screen.queryByTestId('personal-error')).not.toBeInTheDocument()
  })

  // 다음 페이지가 남은 동안 마지막 섹션(오늘)은 건수를 숨긴다 — 위 섹션(지남)은 완결이라 정확한 건수를 보인다(WP-918).
  test('다음 페이지가 남으면 마지막 섹션 건수는 숨기고 위 섹션 건수는 보인다', async () => {
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const api = personalApi(
      [
        createIssue({ id: 1, projectKey: KEY, number: 1, title: '지난 작업', dueDate: '2020-01-10' }),
        createIssue({ id: 2, projectKey: KEY, number: 2, title: '오늘 작업', dueDate: today }),
      ],
      { nextCursor: 'c1|page2' },
    )
    await open(`/projects/${KEY}`, api, 'personal-task-row-2')
    expect(screen.getByTestId('personal-section-count-overdue')).toHaveTextContent('1')
    expect(screen.queryByTestId('personal-section-count-today')).not.toBeInTheDocument()
  })
})

describe('작업 상세 모달(?task=, WP-1374)', () => {
  /** 모달 안의 메모 칸·속성 레일. */
  const modal = () => screen.getByTestId('personal-task-modal')

  // 행 클릭 한 번으로 넓은 모달이 열리고 URL 에 task 가 반영되며 제목 버튼이 열림(aria-expanded)이 된다. 옛 옆 칸(panel)은 없다.
  test('행 클릭 → 넓은 모달 + ?task=1 — 왼쪽 메모, 오른쪽 속성 레일(상태·우선순위·마감·담당자·AI 에게 맡기기·라벨)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await user.click(screen.getByTestId('personal-task-row-1'))
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    expect(screen.queryByTestId('personal-task-panel')).not.toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')
    await waitFor(() => expect(screen.getByTestId('personal-task-open-1')).toHaveAttribute('aria-expanded', 'true'))
    await waitFor(() => expect(within(modal()).getByTestId('personal-task-panel-title')).toHaveTextContent('블로그 초안'))
    const memo = await within(modal()).findByTestId('personal-task-memo')
    expect(within(memo).getByRole('heading', { name: '메모' })).toBeInTheDocument()
    expect(memo).toHaveTextContent('서론은 짧게')
    const rail = within(modal()).getByTestId('personal-task-rail')
    for (const label of ['상태', '우선순위', '마감', '담당자', 'AI에게 맡기기', '라벨']) {
      expect(within(rail).getByText(label, { exact: true })).toBeInTheDocument()
    }
  })

  // WP-1544 — 행은 버튼이 아니고(role 없음) 안의 「완료 토글」·제목 버튼은 서로 중첩되지 않는다(버튼 안 버튼 금지).
  // 제목 버튼이 키보드 접근점(aria-haspopup=dialog) — Enter 가 행 onClick 으로 버블해 모달이 열린다(클릭으로 여는 경로는 위 테스트).
  test('행은 버튼이 아니고 완료 토글·제목 버튼이 중첩 없이 나란하다 — 제목 버튼 Enter 로 모달이 열린다 (WP-1544)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    const row = screen.getByTestId('personal-task-row-1')
    expect(row).not.toHaveAttribute('role')
    expect(row).not.toHaveAttribute('tabindex')
    expect(row).not.toHaveAttribute('aria-pressed')
    within(row).getByRole('button', { name: '완료 토글' })
    const title = within(row).getByRole('button', { name: '블로그 초안' })
    for (const b of within(row).getAllByRole('button')) expect(b.querySelector('button, [role="button"]')).toBeNull()
    expect(title).toHaveAttribute('aria-haspopup', 'dialog')
    expect(title).toHaveAttribute('aria-expanded', 'false')

    title.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')
    await waitFor(() => expect(title).toHaveAttribute('aria-expanded', 'true'))
  })

  // WP-1544 — 행은 포커스를 받지 않으므로, 행의 빈 곳·마감을 눌러 열어도 제목 버튼에 포커스를 둔다(모달이 닫히면 그리로 돌아온다).
  test('행의 마감 글자를 눌러 열면 제목 버튼에 포커스가 간다 (WP-1544)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', dueDate: '2020-01-10' })])
    const { user } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await user.click(within(screen.getByTestId('personal-task-row-1')).getByText(/2020\. 1\. 10/))
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('personal-task-open-1')).toHaveFocus())
  })

  // WP-1544 — 완료 토글이 진행 중(disabled)이면 넓힌 누름 영역 위의 클릭이 행으로 새어 모달을 열지 않는다.
  test('완료 토글 저장 중(disabled)에 그 위를 눌러도 모달이 열리지 않는다 (WP-1544)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO' })])
    // PATCH 를 붙잡아 두어 완료 토글이 disabled 인 상태를 만든다 — 테스트 끝에 풀어 준다.
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    api.handlers.unshift(http.patch(`${BASE}/issues/:num`, async () => {
      await held
      return HttpResponse.json({ message: 'late' }, { status: 500 })
    }))
    const { location } = await open(`/projects/${KEY}`, api, 'personal-task-check-1')
    const check = screen.getByTestId('personal-task-check-1')
    fireEvent.click(check)
    await waitFor(() => expect(check).toBeDisabled())
    // 브라우저에 따라 disabled 버튼 안 아이콘의 클릭이 부모까지 올라온다 — 그 경우를 아이콘에 직접 쏘아 재현한다.
    fireEvent.click(check.firstElementChild!)
    expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBeNull()
    release()
  })

  // Esc 로 모달을 닫으면 URL 에서 task 가 빠진다.
  test('Esc 로 모달이 닫히고 URL 에서 task 가 빠진다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await screen.findByTestId('personal-task-memo')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(paramsOf(location()).get('task')).toBeNull()
  })

  // WP-698(E2E 에서 이관) — 모달 안 선택 목록을 Esc 로 닫으면 목록만 닫히고 모달은 남는다. 다음 Esc 에서 모달이 닫힌다.
  test('모달 안 상태 목록을 Esc 로 닫으면 목록만 닫혀 모달은 남고, 다음 Esc 에 모달이 닫힌다 (WP-698)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(modal()).findByTestId('issue-status-select'))
    expect(await screen.findByRole('listbox')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
    expect(modal()).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(paramsOf(location()).get('task')).toBeNull()
  })

  // E2E 에서 이관 — 브라우저 history 항목(state.key)으로 낡은 스냅숏을 가르는 useHistoryParam 가드를 지난다. 이 파일의 라우터는 jsdom 의 실제 세션
  // 히스토리라 두 번째 이동부터도 재현된다(WP-995) — 닫은 직후 settleHistory 로 이동이 끝나길 기다린다.
  test('모달을 닫고 다른 행을 누르면 그 작업으로 다시 열린다', async () => {
    const api = personalApi([
      createIssue({ projectKey: KEY, number: 1, title: '작업1', status: 'TODO' }),
      createIssue({ projectKey: KEY, number: 2, title: '작업2', status: 'TODO' }),
    ])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await user.click(screen.getByTestId('personal-task-row-1'))
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    await settleHistory()
    // 열림 상태는 제목 버튼(aria-expanded)이 가진다 — 닫히면 false.
    await waitFor(() => expect(screen.getByTestId('personal-task-open-1')).toHaveAttribute('aria-expanded', 'false'))

    await user.click(screen.getByTestId('personal-task-row-2'))
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('2')
    await waitFor(() => expect(within(modal()).getByTestId('personal-task-panel-title')).toHaveTextContent('작업2'))
  })

  // 머리의 ✕ 도 같은 닫기다.
  test('머리 ✕ 를 누르면 모달이 닫히고 task 가 빠진다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(within(modal()).getByTestId('personal-task-close'))
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(paramsOf(location()).get('task')).toBeNull()
  })

  // 열린 행은 선택 배경으로 표시한다.
  test('열린 행은 bg-selected 로 표시한다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    expect(await screen.findByTestId('personal-task-row-1')).toHaveClass('bg-selected')
  })

  // 개인 모달은 라벨을 보이고, 팀 전용(사이클·관계·구독)은 감춘다. 채팅은 본문에 두지 않는다 — 머리 버튼이 서랍을 연다.
  test('모달은 라벨 노출 / 사이클·관계·구독·본문 채팅 미노출', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', labels: [LABEL] })])
    await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const m = modal()
    await waitFor(() => expect(within(m).getByTestId('personal-task-rail')).toHaveTextContent('긴급'))
    expect(await within(m).findByTestId('issue-chat-open')).toBeInTheDocument()
    expect(within(m).queryByTestId('chat-composer-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument()
    expect(within(m).queryByText('사이클')).not.toBeInTheDocument()
    expect(within(m).queryByTestId('property-group-relations')).not.toBeInTheDocument()
    expect(within(m).queryByText('관계', { exact: true })).not.toBeInTheDocument()
    expect(within(m).queryByText('구독')).not.toBeInTheDocument()
  })

  // 체크리스트·보드 모두 같은 넓은 모달로 연다(옛: 체크리스트=옆 칸, 보드=좁은 모달).
  test('체크리스트 ?task= 와 보드 ?task= 모두 같은 넓은 모달(옆 칸 없음)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO' })])
    const first = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    expect(await screen.findByTestId('personal-task-rail')).toBeInTheDocument()
    first.unmount()
    await open(`/projects/${KEY}?view=board&task=1`, personalApi([createIssue({ projectKey: KEY, number: 1, status: 'TODO' })]), 'personal-task-modal')
    expect(await screen.findByTestId('personal-task-rail')).toBeInTheDocument()
    expect(screen.queryByTestId('personal-task-panel')).not.toBeInTheDocument()
  })

  // 보드 카드 링크는 풀페이지(/issues/1)가 아니라 같은 화면의 ?task= 모달로 열고, 걸려 있던 필터는 남긴다(#616).
  test('보드 카드 클릭 → ?task=1 모달(풀페이지 아님), priority 필터 유지 (#616)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '높음작업', status: 'TODO', priority: 'HIGH' })])
    const { user, location } = await open(`/projects/${KEY}?view=board&priority=HIGH`, api, 'issue-card-1')
    await user.click(within(screen.getByTestId('issue-card-1')).getByRole('link'))
    expect(await screen.findByTestId('personal-task-modal')).toBeInTheDocument()
    const p = paramsOf(location())
    expect(location().startsWith(`/projects/${KEY}?`)).toBe(true)
    expect([p.get('view'), p.get('task'), p.get('priority')]).toEqual(['board', '1', 'HIGH'])
  })

  // 모달을 Esc 로 닫아도 필터는 남는다(#616).
  test('보드 모달을 Esc 로 닫으면 task 만 빠지고 priority 필터는 유지된다 (#616)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '높음작업', status: 'TODO', priority: 'HIGH' })])
    const { user, location } = await open(`/projects/${KEY}?view=board&priority=HIGH&task=1`, api, 'personal-task-modal')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    expect(paramsOf(location()).get('priority')).toBe('HIGH')
  })

  // 없는 작업(404)은 모달 안 안내 + 닫기로 끝난다.
  test('존재하지 않는 task 진입 → 오류 안내, 닫기 누르면 task 가 빠진다', async () => {
    const api = personalApi()
    const { user, location } = await open(`/projects/${KEY}?task=999`, api, 'personal-task-panel-notfound')
    await user.click(within(screen.getByTestId('personal-task-panel-notfound')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
  })

  // 알림·북마크의 풀페이지 이슈 주소는 개인 프로젝트에선 ?task= 주소로 바뀐다(#207).
  test('개인 프로젝트의 풀페이지 이슈 URL 은 ?task= 모달로 리다이렉트된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { location } = await open(`/projects/${KEY}/issues/1`, api, 'personal-task-modal')
    expect(location()).toBe(`/projects/${KEY}/issues?task=1`)
  })

  // 담당자가 있으면 픽커 트리거가 아이콘 대신 아바타(이니셜·사진)를 그린다(#362).
  test('모달 담당자 픽커 — 담당자가 있으면 아바타를 그린다 (#362)', async () => {
    const me: UserSummary = { id: 1, username: 'testuser', name: '테스트 사용자', kind: 'HUMAN' }
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '담당자있는작업', assignees: [me] })], {
      members: [createMember({ userId: me.id, username: me.username, name: me.name })],
    })
    await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const trigger = await screen.findByTestId('assignee-picker-trigger')
    expect(trigger.querySelector('img') ?? within(trigger).queryByText('테')).not.toBeNull()
  })
})

describe('개인 작업 삭제 (WP-2036)', () => {
  const openDetail = async (opts: ApiOptions = {}) => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: 'Test' })], opts)
    const view = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await waitFor(() => expect(screen.getByTestId('personal-task-panel-title')).toHaveTextContent('Test'))
    return { api, ...view }
  }

  test('삭제 → 확인 → DELETE 1회 → ?task 사라짐 → 성공 토스트', async () => {
    const { api, user, location } = await openDetail()
    await user.click(await screen.findByTestId('personal-task-delete'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('작업 삭제')).toBeInTheDocument()
    expect(within(dialog).getByText('"Test" 작업을 삭제할까요? 이 작업은 되돌릴 수 없습니다.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '취소' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeInTheDocument()
    await user.click(screen.getByTestId('personal-task-delete-confirm'))
    expect(await screen.findByText('작업을 삭제했습니다')).toBeInTheDocument()
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    expect(api.deleteCalls).toEqual([1])
  })

  // 확인 연타 — 같은 틱에 두 번 눌러도 삭제 요청은 한 번만 나간다(되돌릴 수 없는 작업의 이중 요청 방지).
  // fireEvent 는 매번 다시 그려 두 번째 클릭이 disabled 에 막히므로 act 안에서 dispatchEvent 로 같은 틱에 보낸다.
  test('확인을 같은 틱에 두 번 눌러도 DELETE 는 한 번만 간다', async () => {
    const { api, user, location } = await openDetail({ deleteDelayMs: 100 })
    await user.click(await screen.findByTestId('personal-task-delete'))
    const confirm = await screen.findByTestId('personal-task-delete-confirm')
    act(() => {
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(await screen.findByText('작업을 삭제했습니다')).toBeInTheDocument()
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    expect(api.deleteCalls).toEqual([1])
  })

  test('취소하면 요청 없음·상세 그대로', async () => {
    const { api, user } = await openDetail()
    await user.click(await screen.findByTestId('personal-task-delete'))
    await user.click(await screen.findByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(api.deleteCalls).toHaveLength(0)
    expect(screen.getByTestId('personal-task-panel-title')).toHaveTextContent('Test')
  })

  test('404 이면 오류 토스트·상세 유지', async () => {
    const { api, user, location } = await openDetail({ deleteError: { status: 404, message: '이슈를 찾을 수 없습니다' } })
    await user.click(await screen.findByTestId('personal-task-delete'))
    const fetched = api.detailGets.length
    await user.click(await screen.findByTestId('personal-task-delete-confirm'))
    expect(await screen.findByText('이슈를 찾을 수 없습니다')).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
    // 실패 뒤 확인 창은 닫힌다.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    // 404 면 상세를 다시 읽어 이미 지워진 작업이면 「찾을 수 없음」으로 바뀌게 한다.
    await waitFor(() => expect(api.detailGets.length).toBeGreaterThan(fetched))
  })

  // 메모를 고치던 중 삭제해도 「버리고 닫을까요」를 다시 묻지 않고 상세를 닫고 초안을 지운다.
  test('고친 메모가 있어도 삭제하면 버림 확인 없이 상세가 닫히고 메모 초안이 지워진다', async () => {
    const { user, location } = await openDetail()
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    // 메모 편집칸 원문을 바꾼다(편집 칸 헬퍼는 다른 describe 안이라 여기서 직접 부른다).
    setRichBody(within(screen.getByTestId('personal-task-memo')).getByTestId('issue-body-textarea'), '서론은 짧게 고침', KEY)
    const draft = () => {
      const key = Object.keys(window.localStorage).find((k) => k.endsWith(`:${KEY}:1`))
      return key ? (readIssueBodyDraftEntry(key)?.text ?? null) : null
    }
    await waitFor(() => expect(draft()).toBe('서론은 짧게 고침'), { timeout: 3000 })
    await user.click(screen.getByTestId('personal-task-delete'))
    await user.click(await screen.findByTestId('personal-task-delete-confirm'))
    expect(await screen.findByText('작업을 삭제했습니다')).toBeInTheDocument()
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    expect(screen.queryByTestId('personal-task-discard-dialog')).not.toBeInTheDocument()
    expect(draft()).toBeNull()
  })

  // WP-3480: 작업을 지우면 답하지 않은 옛 초안까지 지운다 — 「버리고 닫기」와 달리 남길 대상이 없다.
  test('작업을 삭제하면 답하지 않은 옛 메모 초안까지 지워진다', async () => {
    const { user, location } = await openDetail()
    const memo = () => screen.getByTestId('personal-task-memo')
    const enterMemo = async () => user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    const write = (text: string) => setRichBody(within(memo()).getByTestId('issue-body-textarea'), text, KEY)
    const draftKey = () => Object.keys(window.localStorage).find((k) => k.endsWith(`:${KEY}:1`))
    // 초안 키를 알아낸 뒤, 그 자리에 옛 초안을 두고 다시 편집에 들어간다.
    await enterMemo()
    write('키 확인')
    await waitFor(() => expect(draftKey()).toBeDefined(), { timeout: 3000 })
    const key = draftKey()!
    await user.click(within(memo()).getByTestId('issue-body-cancel'))
    window.localStorage.setItem(key, '옛 메모 초안')
    await enterMemo()
    expect(within(memo()).getByTestId('issue-body-draft-banner')).toBeInTheDocument()
    write('서론은 짧게 고침')
    await user.click(screen.getByTestId('personal-task-delete'))
    await user.click(await screen.findByTestId('personal-task-delete-confirm'))
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    expect(window.localStorage.getItem(key)).toBeNull()
  })

  test('하위 작업이 있으면 함께 삭제 안내, 없으면 안내 없음', async () => {
    const { user, unmount } = await openDetail({ childCount: 2 })
    await user.click(await screen.findByTestId('personal-task-delete'))
    expect(await screen.findByText('하위 작업 2개도 함께 삭제됩니다.')).toBeInTheDocument()
    unmount()
    const zero = await openDetail({ childCount: 0 })
    await zero.user.click(await screen.findByTestId('personal-task-delete'))
    await screen.findByRole('alertdialog')
    expect(screen.queryByText(/하위 작업 .*개도 함께 삭제됩니다/)).not.toBeInTheDocument()
  })

  test('viewerCanDelete 가 거짓이면 삭제 단추가 없다', async () => {
    await openDetail({ canDelete: false })
    await screen.findByTestId('personal-task-memo')
    expect(screen.queryByTestId('personal-task-delete')).not.toBeInTheDocument()
  })
})

describe('메모 편집(WP-1374)', () => {
  const memo = () => screen.getByTestId('personal-task-memo')
  /** 메모 편집칸(본문 모드 RichInput, WP-1656). */
  const memoEditor = () => within(memo()).getByTestId('issue-body-textarea')
  /** 메모 편집칸 원문을 바꾼다 — 편집칸이 원문을 여는 규칙 그대로(줄 = 문단). */
  const writeMemo = (text: string) => setRichBody(memoEditor(), text, KEY)
  /**
   * 메모 편집칸에서 Esc — 브라우저처럼 편집칸(contentEditable)에서 누른 키로 보낸다.
   * jsdom 은 isContentEditable 을 계산하지 않아 모달의 「글 칸 Esc 는 모달을 닫지 않음」(isTextEntryTarget) 판정이 거짓이 되므로 브라우저 값을 준다.
   */
  const escapeInMemo = () => {
    const el = memoEditor()
    Object.defineProperty(el, 'isContentEditable', { value: true, configurable: true })
    fireEvent.keyDown(el, { key: 'Escape' })
  }

  // 메모를 누르면 원문 편집칸 → 저장하면 PATCH { body, version(편집 시작 때) } → 보기로 돌아와 새 메모(마크다운)가 보인다.
  test('메모 누르기 → 원문 편집 → 저장 → PATCH { body, version }, 새 메모가 마크다운으로 보인다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', version: 3 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    expect(memoEditor()).toHaveTextContent(/^서론은 짧게$/)
    // 접근성 이름은 보기 영역 「메모 편집」에서 동작어를 뗀 「메모」.
    expect(memoEditor()).toHaveAttribute('aria-label', '메모')
    writeMemo('**결론** 먼저\n\n- 하나')
    await user.click(within(memo()).getByTestId('issue-body-save'))
    await waitFor(() => expect(api.patches.map((p) => p.body)).toEqual([{ body: '**결론** 먼저\n\n- 하나', version: 3 }]))
    const view = await within(memo()).findByRole('button', { name: '메모 편집' })
    await waitFor(() => expect(view.querySelector('strong')).toHaveTextContent('결론'))
    expect(within(view).getByRole('listitem')).toHaveTextContent('하나')
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
  })

  // 메모를 쓰다 상태를 바꿔도(내 저장으로 version 이 오름) 스스로와 충돌하지 않는다 — 편집 기준 version 이 함께 오른다(#611).
  test('메모 편집 중 상태를 바꾼 뒤 저장해도 409 없이 새 version 으로 저장된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO', version: 3 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    // 상태를 「진행 중」으로 — 속성 레일의 상태 선택.
    await user.click(within(screen.getByTestId('personal-task-rail')).getByTestId('issue-status-select'))
    await user.click(await screen.findByRole('option', { name: /진행 중/ }))
    await waitFor(() => expect(api.patches).toHaveLength(1))
    expect(api.patches[0].body).toMatchObject({ version: 3 })
    writeMemo('서론은 짧게 추가')
    await user.click(within(memo()).getByTestId('issue-body-save'))
    await waitFor(() => expect(api.patches).toHaveLength(2))
    expect(api.patches[1].body).toEqual({ body: '서론은 짧게 추가', version: 4 })
    expect(screen.queryByText('다른 사용자가 먼저 이 이슈를 수정했습니다')).not.toBeInTheDocument()
  })

  // 편집칸의 Esc 는 편집 취소 몫 — 모달은 그대로 남고 요청도 없다. 다음 Esc 가 모달을 닫는다.
  test('메모 편집칸에서 Esc → 편집만 취소되고 모달은 남는다, 다음 Esc 에 모달이 닫힌다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    writeMemo('서론은 짧게 고침')
    escapeInMemo()
    await waitFor(() => expect(within(memo()).queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBe('1')
    expect(api.patches).toEqual([])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
  })

  // WP-1656 최종 검토: 모달이 막은 Esc 도 멘션 팝업이 먼저다 — 후보가 보이는 팝업에서 Esc 는 팝업만 닫고 편집·초안을 지킨다.
  // 다음 Esc(팝업 없음)는 지금처럼 편집 취소. 맞는 멤버가 없는 @단어(보이는 팝업 없음)에서는 바로 취소다.
  test('메모 편집칸에서 멘션 후보가 보일 때 Esc 는 팝업만 닫고 편집·초안을 지킨다, 다음 Esc 에 편집이 취소된다', async () => {
    const me = createMember({ userId: 1, username: 'testuser', name: '테스트 사용자' })
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })], { members: [me] })
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    // 이 작업의 메모 초안(localStorage, #824) — 키는 사용자·워크스페이스·작업으로 정해진다(끝이 :PME:1).
    const draft = () => {
      const key = Object.keys(window.localStorage).find((k) => k.endsWith(`:${KEY}:1`))
      return key ? (readIssueBodyDraftEntry(key)?.text ?? null) : null
    }
    const editor = richEditorOf(memoEditor())
    await act(async () => {
      editor.commands.focus('end')
      editor.commands.insertContent(' @테스')
    })
    expect(await screen.findByTestId('chat-mention-popover')).toBeInTheDocument()
    await waitFor(() => expect(draft()).toBe('서론은 짧게 @테스'), { timeout: 3000 })
    escapeInMemo()
    expect(memoEditor()).toHaveTextContent('서론은 짧게 @테스')
    expect(draft()).toBe('서론은 짧게 @테스')
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
    escapeInMemo()
    await waitFor(() => expect(within(memo()).queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    expect(api.patches).toEqual([])
  })

  // 409 가 아닌 실패(500)는 편집 기준 version 을 지킨다(팀 이슈 상세와 같다). 편집하는 사이 다른 사람이 메모를 바꿔 화면이 version 4 를
  // 불러왔어도, 다시 저장은 편집 시작 때의 3 으로 보내 409 로 알게 한다 — 기준을 풀어 버리면 화면의 4 로 보내 그 변경을 덮어쓴다.
  test('메모 저장이 500 으로 실패해도 편집 기준 version 을 지켜, 그 사이 바뀐 메모를 덮어쓰지 않는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', version: 3 })], { patchFailures: [500] })
    const { user, queryClient } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    writeMemo('서론은 짧게 추가')
    // 그 사이 다른 사람(AI)이 메모를 바꿔 version 4 — 화면이 다시 불러온다.
    const fetched = api.detailGets.length
    api.db.get(1)!.version = 4
    api.bodies.set(1, '다른 사람이 바꾼 메모')
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(api.detailGets.length).toBeGreaterThan(fetched))
    await user.click(within(memo()).getByTestId('issue-body-save'))
    await waitFor(() => expect(api.patches).toHaveLength(1))
    expect(await within(memo()).findByTestId('issue-body-textarea')).toHaveTextContent(/^서론은 짧게 추가$/)
    await user.click(within(memo()).getByTestId('issue-body-save'))
    await waitFor(() => expect(api.patches).toHaveLength(2))
    expect(api.patches.map((p) => p.body)).toEqual([
      { body: '서론은 짧게 추가', version: 3 },
      { body: '서론은 짧게 추가', version: 3 },
    ])
  })

  // WP-2095 최종 리뷰 — 최신 메모로 다시 쓴 뒤 초안 [불러오기] 로 되살린 내 글 저장도 확인 없이 덮어쓰지 않는다(팀 이슈 상세와 같다).
  test('최신 메모로 다시 쓰고 내 글을 불러와 저장해도 요청이 가지 않고 충돌 안내가 다시 뜨며, 덮어쓰기를 확인해야 저장된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', version: 3 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    writeMemo('공들여 쓴 메모')
    // 그 사이 다른 쪽(AI)이 메모를 먼저 바꿔 version 4.
    api.db.get(1)!.version = 4
    api.bodies.set(1, '다른 쪽 메모')
    await user.click(within(memo()).getByTestId('issue-body-save'))
    await waitFor(() => expect(api.patches).toHaveLength(1))
    await user.click(await within(await screen.findByTestId('issue-edit-conflict-body')).findByRole('button', { name: '최신 본문으로 다시 쓰기' }))
    await waitFor(() => expect(screen.queryByTestId('issue-edit-conflict-body')).not.toBeInTheDocument())
    await user.click(await screen.findByTestId('issue-body-draft-restore'))
    // 되살린 내 글 — 충돌 안내가 다시 뜬다.
    const banner = await screen.findByTestId('issue-edit-conflict-body')
    expect(memoEditor()).toHaveTextContent(/^공들여 쓴 메모$/)
    await user.click(within(memo()).getByTestId('issue-body-save'))
    expect(api.patches).toHaveLength(1)
    expect(api.bodies.get(1)).toBe('다른 쪽 메모')
    await user.click(within(banner).getByRole('button', { name: '내 글로 덮어쓰기…' }))
    await user.click(await screen.findByRole('button', { name: '덮어쓰기' }))
    await waitFor(() => expect(api.patches).toHaveLength(2))
    expect(api.patches[1].body).toEqual({ body: '공들여 쓴 메모', version: 4 })
    expect(api.bodies.get(1)).toBe('공들여 쓴 메모')
  })

  // 고친 메모를 저장하지 않고 닫으려 하면(✕·Esc) 먼저 묻는다 — 「계속 쓰기」는 모달·입력을 그대로 두고, 「버리고 닫기」는 요청 없이 닫는다.
  test('고친 메모를 두고 ✕·Esc 로 닫으려 하면 확인을 묻고, 계속 쓰기는 입력을 지키며 버리고 닫기는 요청 없이 닫는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    writeMemo('서론은 짧게 고침')
    // ✕ — 확인 창, 모달·task 는 그대로.
    await user.click(screen.getByTestId('personal-task-close'))
    const confirm = await screen.findByTestId('personal-task-discard-dialog')
    expect(confirm).toHaveTextContent('저장하지 않은 메모를 버릴까요?')
    expect(paramsOf(location()).get('task')).toBe('1')
    await user.click(within(confirm).getByTestId('personal-task-discard-keep'))
    await waitFor(() => expect(screen.queryByTestId('personal-task-discard-dialog')).not.toBeInTheDocument())
    expect(memoEditor()).toHaveTextContent(/^서론은 짧게 고침$/)
    // 편집칸 밖(닫기 단추)에서 누른 Esc 도 같은 확인을 띄운다.
    act(() => screen.getByTestId('personal-task-close').focus())
    await user.keyboard('{Escape}')
    await user.click(within(await screen.findByTestId('personal-task-discard-dialog')).getByTestId('personal-task-discard-confirm'))
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(paramsOf(location()).get('task')).toBeNull()
    expect(api.patches).toEqual([])
  })

  // 바깥(dim) 클릭도 같은 확인 — 메모를 고치지 않았으면 묻지 않고 바로 닫는다.
  test('고친 메모를 두고 바깥을 누르면 확인을 묻고, 고치지 않았으면 바로 닫힌다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' }))
    writeMemo('서론은 짧게 고침')
    fireEvent.pointerDown(document.querySelector('[data-slot="dialog-overlay"]')!)
    expect(await screen.findByTestId('personal-task-discard-dialog')).toBeInTheDocument()
    await user.click(screen.getByTestId('personal-task-discard-keep'))
    // 편집을 취소(Esc)해 고친 것이 없어지면 바깥 클릭은 묻지 않고 닫는다.
    escapeInMemo()
    await waitFor(() => expect(within(memo()).queryByTestId('issue-body-textarea')).not.toBeInTheDocument())
    fireEvent.pointerDown(document.querySelector('[data-slot="dialog-overlay"]')!)
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(screen.queryByTestId('personal-task-discard-dialog')).not.toBeInTheDocument()
    expect(paramsOf(location()).get('task')).toBeNull()
  })

  // 내용 수정 권한이 없으면(viewerCanEditContent=false) 메모를 눌러도 편집칸이 열리지 않는다 — 팀 이슈 본문과 같은 권한.
  test('내용 수정 권한이 없으면 메모 편집이 비활성이다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })], { canEditContent: false })
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const view = await within(await screen.findByTestId('personal-task-memo')).findByRole('button', { name: '메모 편집' })
    expect(view).toHaveAttribute('aria-disabled', 'true')
    await user.click(view)
    expect(within(memo()).queryByTestId('issue-body-textarea')).not.toBeInTheDocument()
  })
})

describe('채팅 서랍(WP-1374 — WP-1372 링크·알림 진입 보존)', () => {
  const drawer = () => screen.getByTestId('issue-chat-drawer')
  const drawerInput = () => within(drawer()).getByTestId('chat-composer-input')

  /** 다른 사람의 메시지(id 5) 1건이 있는 읽지 않은 스레드. */
  function withUnreadThread(api: ReturnType<typeof personalApi>) {
    // 스레드 미리보기(recentMessages)와 목록 조회가 같은 메시지를 줘야 한다 — 목록이 진실이라 시드(자리표시자)를
    // 덮어쓰는데, 목록이 빈 배열이면 열자마자 메시지가 사라진다(WP-3064 리뷰의 placeholder 방식).
    const message = createChatMessage({
      id: 5,
      threadId: 100,
      authorId: 99,
      authorName: '아키',
      authorKind: 'AGENT',
      body: '확인 부탁드려요',
    })
    const thread = createChatThread({
      members: [createChatMember({ userId: 1, lastReadMessageId: null })],
      recentMessages: [message],
    })
    api.handlers.unshift(
      http.get(`${BASE}/issues/1/chat/thread`, () => HttpResponse.json(thread)),
      http.get('/api/v1/chat/threads/100/messages', () =>
        HttpResponse.json({ items: [message], nextCursor: null, hasMore: false }),
      ),
      http.post('/api/v1/chat/threads/100/read', () => new HttpResponse(null, { status: 204 })),
    )
  }

  // 머리의 채팅 버튼 — 팀 이슈와 같은 버튼·읽지 않은 수. 누르면 모달 위 오른쪽 서랍이 열리고 주소에 chat=1, 배지는 사라진다.
  test('머리 채팅 버튼 — 읽지 않은 수를 보이고, 누르면 서랍이 열리며 ?chat=1, 모달은 남는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    withUnreadThread(api)
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const header = screen.getByTestId('personal-task-panel-title').parentElement!
    const button = await within(header).findByTestId('issue-chat-open')
    await waitFor(() => expect(within(button).getByTestId('issue-chat-unread-badge')).toHaveTextContent('1'))
    expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument()
    await user.click(button)
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect(await within(drawer()).findByText('확인 부탁드려요')).toBeInTheDocument()
    expect([paramsOf(location()).get('task'), paramsOf(location()).get('chat')]).toEqual(['1', '1'])
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
    await waitFor(() => expect(within(button).queryByTestId('issue-chat-unread-badge')).not.toBeInTheDocument())
  })

  // ESC 는 위에 있는 것부터 — 첫 Esc 는 서랍만 닫아 chat 만 빠지고 모달로 돌아온다. 다음 Esc 가 모달을 닫는다.
  // (닫힌 뒤 포커스가 채팅 버튼으로 돌아오는지는 jsdom 의 중첩 포커스 가둠으로 판정되지 않아 E2E @input 이 본다.)
  test('서랍이 열린 채 Esc → 서랍만 닫혀 chat 만 빠지고 모달은 남는다, 다음 Esc 에 모달이 닫힌다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    withUnreadThread(api)
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await screen.findByTestId('issue-chat-open'))
    await waitFor(() => expect(drawerInput()).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
    expect([paramsOf(location()).get('task'), paramsOf(location()).get('chat')]).toEqual(['1', null])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    expect(paramsOf(location()).get('task')).toBeNull()
  })

  // 알림·「내 AI 작업」의 채팅 링크(/issues/N?chat=1) → 리다이렉트가 chat 을 이어 줘 모달 + 서랍이 함께 열린다(WP-1372 동작 보존).
  // 처음부터 열린 서랍을 닫으면(✕) chat 만 지운다 — 출발 화면으로 되돌아가 모달까지 닫히지 않는다.
  test('/issues/1?chat=1 진입 → ?task=1&chat=1 모달 + 서랍(입력칸 포커스), 서랍 ✕ 는 chat 만 지우고 모달은 남는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    withUnreadThread(api)
    const { user, location } = await open(`/projects/${KEY}/issues/1?chat=1`, api, 'personal-task-modal')
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues?task=1&chat=1`)
    await waitFor(() => expect(drawerInput()).toHaveFocus())
    await user.click(within(drawer()).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(location()).toBe(`/projects/${KEY}/issues?task=1`)
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
  })

  // 앱 안 링크(알림 목록 등 이전 화면이 있는 상태)로 들어온 서랍도 닫으면 chat 만 지운다 — 팀 이슈 서랍처럼 출발 화면으로 되돌아가면
  // 모달까지 함께 닫혀 버린다. 이전 화면(/projects/PME)에서 채팅 링크로 이동(push)한 상황을 브라우저 히스토리로 만든다.
  test('이전 화면에서 채팅 링크로 들어와 서랍을 닫으면 출발 화면으로 되돌아가지 않고 chat 만 지운다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    withUnreadThread(api)
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    act(() => {
      window.history.pushState({ usr: null, key: 'link', idx: 1 }, '', `/projects/${KEY}/issues/1?chat=1`)
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues?task=1&chat=1`)
    await user.click(within(drawer()).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(location()).toBe(`/projects/${KEY}/issues?task=1`)
    expect(screen.getByTestId('personal-task-modal')).toBeInTheDocument()
  })

  // chat 이 없으면 서랍 없이 모달만 연다(회귀).
  test('chat 없이 /issues/1 진입 → ?task=1 모달만, 서랍은 열리지 않는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { location } = await open(`/projects/${KEY}/issues/1`, api, 'personal-task-modal')
    expect(await screen.findByTestId('personal-task-memo')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues?task=1`)
    expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument()
  })

  // 이슈챗 알림(AI 질문)의 이동 주소도 같은 길 — 모달 + 서랍.
  test('이슈챗 알림 주소로 진입 → 모달 + 서랍', async () => {
    const target = notifTarget({ type: 'AI_QUESTION', projectKey: KEY, issueNumber: 1 } as NotificationResponse)
    expect(target).toBe(`/projects/${KEY}/issues/1?chat=1`)
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    withUnreadThread(api)
    await open(target, api, 'personal-task-modal')
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect(await within(drawer()).findByText('확인 부탁드려요')).toBeInTheDocument()
  })

  // 보드도 같은 딥링크 — 모달 + 서랍, 보드·task 는 남는다.
  test('보드 ?task=1&chat=1 → 모달 + 서랍, view·task 유지', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO' })])
    withUnreadThread(api)
    const { location } = await open(`/projects/${KEY}?view=board&task=1&chat=1`, api, 'personal-task-modal')
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect([paramsOf(location()).get('view'), paramsOf(location()).get('task'), paramsOf(location()).get('chat')]).toEqual(['board', '1', '1'])
  })

  // 없는 작업(404)이면 서랍을 열 수 없으므로 chat 을 지운다 — 남겨 두면 다음에 여는 작업(task 만 바꾼다)에 묻어 엉뚱하게 서랍이 열린다.
  test('없는 작업 ?task=999&chat=1 → 오류 안내와 함께 chat 이 빠지고, 다른 작업을 열어도 서랍은 열리지 않는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=999&chat=1`, api, 'personal-task-panel-notfound')
    await waitFor(() => expect(paramsOf(location()).get('chat')).toBeNull())
    expect(paramsOf(location()).get('task')).toBe('999')
    expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument()
    await user.click(within(screen.getByTestId('personal-task-panel-notfound')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    await user.click(await screen.findByTestId('personal-task-row-1'))
    expect(await screen.findByTestId('personal-task-memo')).toBeInTheDocument()
    expect(paramsOf(location()).get('chat')).toBeNull()
    expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument()
  })

  // AI 진행 카드 — agentWork 가 있으면 메모 위에 보이고, 「답변 필요」 배지가 채팅 서랍을 연다. 없으면 카드가 없다.
  test('AI 진행 카드 — 진행 중 작업이 있으면 메모 위에 보이고 「답변 필요」 배지는 서랍을 연다, 없으면 카드 없음', async () => {
    const api = personalApi([
      createIssue({ projectKey: KEY, number: 1, title: '질문 받은 작업', agentWork: [createAgentWork({ worker: agentWorker, state: 'INPUT_REQUIRED' })] }),
      createIssue({ projectKey: KEY, number: 2, title: '평범한 작업' }),
    ])
    const { user, location, unmount } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const card = await within(await screen.findByTestId('personal-task-memo')).findByTestId('agent-work-card')
    expect(card).toHaveTextContent(agentWorker.name)
    await user.click(within(card).getByTestId(`agent-work-${agentWorker.id}-state`))
    expect(await screen.findByTestId('issue-chat-drawer')).toBeInTheDocument()
    expect(paramsOf(location()).get('chat')).toBe('1')
    unmount()
    await open(`/projects/${KEY}?task=2`, api, 'personal-task-modal')
    expect(await screen.findByTestId('personal-task-memo')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-card')).not.toBeInTheDocument()
  })
})

describe('AI 에게 맡기기(WP-989, WP-1314)', () => {
  test('모달에 「AI 에게 맡기기」 칸 — 없으면 「안 함」, 담당 AI 는 내 AI 비서, 매주 월·수 08:30 을 고르면 PUT 하고 요약·다음 실행이 보인다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '주간 보고' })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const panel = screen.getByTestId('personal-task-modal')
    expect(await within(panel).findByText('AI에게 맡기기', { exact: true })).toBeInTheDocument()
    const trigger = await within(panel).findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('안 함')

    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    expect(pop).toHaveTextContent('설명이 AI에게 주는 지시가 됩니다')
    await waitFor(() => expect(within(pop).getByRole('combobox', { name: '담당 AI' })).toHaveTextContent('AI 비서 (내 AI 비서)'))
    expect(pop).toHaveTextContent('결과는 이 작업의 채팅에 남습니다')
    await user.click(within(pop).getByRole('button', { name: '매주' }))
    // 기본 월요일이 켜져 있다 — 수요일을 더한다.
    expect(within(pop).getByRole('button', { name: '월요일' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(pop).getByRole('button', { name: '수요일' }))
    expect(within(pop).getByText('한국 시간')).toBeInTheDocument()
    const time = within(pop).getByLabelText('실행 시각 (한국 시간)')
    await user.clear(time)
    await user.type(time, '08:30')
    // 저장하면 서버가 AI 비서를 담당에 넣는다 — 작업 상세·목록을 다시 받는지 요청 수로 본다.
    const before = { detail: api.detailGets.length, list: api.searches.length }
    await user.click(within(pop).getByRole('button', { name: '저장' }))

    await waitFor(() => expect(api.recurrencePuts).toEqual([{ rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', time: '08:30', agentUserId: 9, skipHolidays: false }]))
    await waitFor(() => expect(api.detailGets.length).toBeGreaterThan(before.detail))
    await waitFor(() => expect(api.searches.length).toBeGreaterThan(before.list))
    await waitFor(() => expect(screen.queryByTestId('task-recurrence-popover')).not.toBeInTheDocument())
    expect(within(panel).getByTestId('task-recurrence-trigger')).toHaveAccessibleName('AI에게 맡기기: AI 비서 · ↻ 매주 월·수 08:30')
    expect(within(panel).getByTestId('task-recurrence-status')).toHaveTextContent('다음 실행 10/29(목) 08:30')
  })

  test('실행 일정 조회가 실패하면 「안 함」 대신 실패 안내 — 편집 버튼 없음, 다시 시도로 회복한다', async () => {
    const fail = { on: true }
    const api = personalApi([createIssue({ projectKey: KEY, number: 1 })], {
      failRecurrenceGet: fail,
      recurrence: recurrenceOf({ rrule: 'FREQ=DAILY' }),
    })
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const err = await screen.findByTestId('task-recurrence-error-state')
    expect(err).toHaveTextContent('실행 일정을 불러오지 못했습니다')
    expect(screen.queryByTestId('task-recurrence-trigger')).not.toBeInTheDocument()
    expect(screen.queryByText('안 함')).not.toBeInTheDocument()
    fail.on = false
    await user.click(within(err).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByTestId('task-recurrence-trigger')).toHaveTextContent('매일 08:30')
  })

  test('매월 29~31일을 고르면 「그 날짜가 없는 달은 건너뜁니다」, 28일 이하는 안내 없음', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const trigger = await screen.findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    await user.click(within(pop).getByRole('button', { name: '매월' }))
    const day = within(pop).getByLabelText('날짜')
    fireEvent.change(day, { target: { value: '28' } })
    expect(within(pop).queryByTestId('task-recurrence-monthday-hint')).not.toBeInTheDocument()
    fireEvent.change(day, { target: { value: '31' } })
    expect(within(pop).getByTestId('task-recurrence-monthday-hint')).toHaveTextContent('그 날짜가 없는 달은 건너뜁니다')
    await user.click(within(pop).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.recurrencePuts).toEqual([{ rrule: 'FREQ=MONTHLY;BYMONTHDAY=31', time: '09:00', agentUserId: 9, skipHolidays: false }]))
  })

  test('요일을 모두 끄고 저장하면 요청 없이 「요일을 하나 이상 고르세요」', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const trigger = await screen.findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    await user.click(within(pop).getByRole('button', { name: '매주' }))
    await user.click(within(pop).getByRole('button', { name: '월요일' }))
    await user.click(within(pop).getByRole('button', { name: '저장' }))
    expect(within(pop).getByRole('alert')).toHaveTextContent('요일을 하나 이상 고르세요')
    expect(api.recurrencePuts).toEqual([])
  })

  test('서버 409(쓸 수 있는 AI 비서 없음)는 그 문구를 보이고 편집기를 닫지 않는다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1 })], {
      recurrencePutError: { status: 409, message: '쓸 수 있는 AI 비서가 없습니다 — 개인 비서를 연결하거나 관리자에게 공통 비서 지정을 요청하세요' },
    })
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const trigger = await screen.findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    await user.click(within(pop).getByRole('button', { name: '매일' }))
    await user.click(within(pop).getByRole('button', { name: '저장' }))
    expect(await screen.findByText('쓸 수 있는 AI 비서가 없습니다 — 개인 비서를 연결하거나 관리자에게 공통 비서 지정을 요청하세요')).toBeInTheDocument()
    expect(api.recurrencePuts).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 9, skipHolidays: false }])
    expect(screen.getByTestId('task-recurrence-popover')).toBeInTheDocument()
    expect(trigger).toHaveTextContent('안 함')
  })

  test('3회 연속 실패로 멈춘 반복은 「멈춤 — 3회 연속 실패」, 「일정 끄기」는 DELETE 하고 「안 함」으로', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1 })], {
      recurrence: recurrenceOf({ rrule: 'FREQ=MONTHLY;BYMONTHDAY=15', enabled: false, consecutiveFailures: 3 }),
    })
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const trigger = await screen.findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toHaveTextContent('매월 15일 08:30'))
    expect(screen.getByTestId('task-recurrence-status')).toHaveTextContent('멈춤 — 3회 연속 실패')
    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    // 편집기는 지금 규칙으로 시작한다.
    expect(within(pop).getByRole('button', { name: '매월' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(pop).getByLabelText('날짜')).toHaveValue(15)
    await user.click(within(pop).getByRole('button', { name: '일정 끄기' }))
    await waitFor(() => expect(api.deletes()).toBe(1))
    await waitFor(() => expect(screen.getByTestId('task-recurrence-trigger')).toHaveTextContent('안 함'))
    expect(screen.queryByTestId('task-recurrence-status')).not.toBeInTheDocument()
  })
})

describe('편집·완료 토글', () => {
  // 체크 = 완료 토글. 행 클릭과 분리돼 모달을 열지 않고, 무효화 재조회로 행이 완료 섹션으로 옮겨 취소선으로 그려진다(WP-918).
  test('체크 토글 → PATCH { status: DONE }, 모달은 열리지 않고 행이 완료 섹션으로 옮겨진다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '운동 계획', status: 'TODO', dueDate: null })])
    const { user } = await open(`/projects/${KEY}`, api, 'personal-task-check-1')
    expect(screen.getByTestId('personal-section-noDue')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: /기한 없음/ })).toBeInTheDocument()
    await user.click(screen.getByTestId('personal-task-check-1'))
    await waitFor(() => expect(api.patches.map((p) => p.body)).toEqual([{ status: 'DONE' }]))
    expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('personal-section-noDue')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { level: 2, name: /완료/ })).toBeInTheDocument()
    await user.click(within(screen.getByTestId('personal-section-done')).getByRole('button'))
    const row = await within(screen.getByTestId('personal-section-done')).findByTestId('personal-task-row-1')
    expect(row.querySelector('.line-through')).toHaveTextContent('운동 계획')
  })

  // #611 — 상세를 보고 있지 않아도 409 뒤 상세를 다시 불러 옛 version 을 버리고, 다음 토글은 새 version 으로 성공한다.
  test('체크리스트 토글이 409 로 충돌하면 최신 version 을 다시 불러와 다음 토글은 성공한다 (#611)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO', version: 1 })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    // 모달을 한 번 열어 상세 캐시(version 1)를 채운 뒤 닫는다.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('personal-task-modal')).not.toBeInTheDocument())
    // 다른 곳에서 먼저 수정됨.
    api.db.get(1)!.version = 2
    const getsBefore = api.detailGets.length
    await user.click(screen.getByTestId('personal-task-check-1'))
    expect(await screen.findByText('다른 사용자가 먼저 이 이슈를 수정했습니다')).toBeInTheDocument()
    expect(api.patches[0].body.version).toBe(1)
    await waitFor(() => expect(api.detailGets.length).toBeGreaterThan(getsBefore))
    await user.click(screen.getByTestId('personal-task-check-1'))
    await waitFor(() => expect(api.db.get(1)!.status).toBe('DONE'))
    expect(api.patches).toHaveLength(2)
    expect(api.patches[1].body.version).toBe(2)
  })

  // 개인 작업은 풀페이지가 막혀 있어 모달(#718)이 유일한 편집 경로 — 제목 연필 → Enter → PATCH { title }, 모달과 뒤 목록이 함께 갱신된다.
  test('모달 제목 연필 → 인라인 편집 → PATCH { title }, 모달 제목과 체크리스트 행이 갱신된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const panel = screen.getByTestId('personal-task-modal')
    expect(within(panel).queryByTestId('personal-task-panel-title-link')).not.toBeInTheDocument()
    await user.click(await within(panel).findByTestId('issue-title-edit'))
    const input = within(panel).getByTestId('issue-title-input')
    await user.clear(input)
    await user.paste('블로그 최종본')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.patches.map((p) => p.body)).toContainEqual({ title: '블로그 최종본' }))
    await waitFor(() => expect(within(panel).getByTestId('personal-task-panel-title')).toHaveTextContent('블로그 최종본'))
    await waitFor(() => expect(screen.getByTestId('personal-task-row-1')).toHaveTextContent('블로그 최종본'))
  })

  // 빈/공백 제목은 zod min(1) 로 막혀 PATCH 없이 원래 제목이 남는다.
  // 제목을 고치던 중 바깥(dim)을 눌러 닫아도 고친 제목은 저장된다 — 닫기 전에 입력칸을 blur 해 제목의 blur 저장을 태운다.
  // (pointerdown 으로 바로 닫혀, 입력칸이 blur 를 받기 전에 사라지면 제목이 소리 없이 없어졌다.)
  test('모달 제목을 고치던 중 바깥을 눌러 닫아도 PATCH { title } 로 저장된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    await user.click(await within(screen.getByTestId('personal-task-panel-title')).findByTestId('issue-title-edit'))
    const input = within(screen.getByTestId('personal-task-panel-title')).getByRole('textbox')
    await user.clear(input)
    await user.paste('바깥 닫기 제목')
    fireEvent.pointerDown(document.querySelector('[data-slot="dialog-overlay"]')!)
    await waitFor(() => expect(paramsOf(location()).get('task')).toBeNull())
    await waitFor(() => expect(api.patches.map((p) => p.body)).toEqual([expect.objectContaining({ title: '바깥 닫기 제목' })]))
  })

  test('모달 제목 편집 — 공백 제목은 PATCH 없이 원복된다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
    const panel = screen.getByTestId('personal-task-modal')
    await user.click(await within(panel).findByTestId('issue-title-edit'))
    const input = within(panel).getByTestId('issue-title-input')
    await user.clear(input)
    await user.paste('   ')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(within(panel).getByTestId('personal-task-panel-title')).toHaveTextContent('블로그 초안'))
    expect(api.patches).toEqual([])
  })

  // 보드 모달 헤더에서도 같은 인라인 편집 — 루프만 유발하던 「전체 보기」 링크는 없다(#718).
  test('보드 모달 헤더에서도 제목 인라인 편집 → PATCH { title } + 제목 갱신 (#718)', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'TODO' })])
    const { user } = await open(`/projects/${KEY}?view=board&task=1`, api, 'personal-task-modal')
    const modal = screen.getByTestId('personal-task-modal')
    expect(within(modal).queryByRole('link', { name: '전체 보기' })).not.toBeInTheDocument()
    await user.click(await within(modal).findByTestId('issue-title-edit'))
    const input = within(modal).getByTestId('issue-title-input')
    await user.clear(input)
    await user.paste('보드 최종본')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.patches.map((p) => p.body)).toContainEqual({ title: '보드 최종본' }))
    await waitFor(() => expect(within(modal).getByTestId('personal-task-panel-title')).toHaveTextContent('보드 최종본'))
  })

  // 개인은 TASK 단일 유형(#226) — 빠른 추가 대화상자에 유형 칸이 없고 POST typeId 는 TASK 로 고정된다.
  test('빠른 추가 다이얼로그는 유형 select 를 숨기고 POST typeId 가 TASK 로 고정된다', async () => {
    const api = personalApi([], { types: systemTypes() })
    const { user } = await open(`/projects/${KEY}`, api, 'personal-empty')
    const header = within(screen.getByTestId('page-header'))
    // 머리의 「설정」 링크는 설정 화면으로 간다(WP-1362). 링크 안 버튼 중첩 없이 링크 하나다(WP-1435).
    expect(header.getByRole('link', { name: '설정' })).toHaveAttribute('href', `/projects/${KEY}/settings`)
    expect(header.queryByRole('button', { name: '설정' })).not.toBeInTheDocument()
    await user.click(header.getByRole('button', { name: /빠른 추가/ }))
    const dialog = await screen.findByRole('dialog')
    expect(screen.queryByTestId('create-type-select')).not.toBeInTheDocument()
    await user.click(within(dialog).getByLabelText(/^제목/))
    await user.paste('새 작업')
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0].typeId).toBe(systemTypes().find((t) => t.name === 'TASK')!.id)
  })
})

describe('툴바 — 검색·필터·그룹 → URL·요청 파라미터', () => {
  // 개인 필터는 상태/우선순위/라벨 등만 — 사이클·유형(팀 전용)과 완료일 기간(WP-873, 종료 이슈 옵트아웃)은 없다.
  // 빠른 필터 칩(WP-1020)은 상태·우선순위만 바로 보이고, 상태 범주·라벨·담당자는 「더 보기」에 있다.
  test('개인 칩은 상태·우선순위, 「더 보기」엔 상태 범주·라벨·담당자(사이클·유형·완료일·보고자 부재)', async () => {
    const api = personalApi()
    const { user } = await open(`/projects/${KEY}`, api, 'personal-checklist')
    const chips = Array.from(within(await screen.findByTestId('quick-filter-bar')).getAllByTestId(/^quick-filter-\w+-trigger$/))
    expect(chips.map((c) => c.dataset.testid)).toEqual(['quick-filter-statusId-trigger', 'quick-filter-priority-trigger'])
    await user.click(screen.getByTestId('quick-filter-more'))
    expect(await screen.findByTestId('quick-filter-more-facet-status')).toBeInTheDocument()
    expect(screen.getByTestId('quick-filter-more-facet-label')).toBeInTheDocument()
    expect(screen.getByTestId('quick-filter-more-facet-assignee')).toBeInTheDocument()
    // 보고자(WP-2320)는 팀 프로젝트 전용 — 개인 프로젝트는 올린 사람이 늘 본인이라 항목이 없다.
    for (const key of ['cycle', 'type', 'closedIn', 'reporter']) {
      expect(screen.queryByTestId(`quick-filter-more-facet-${key}`)).not.toBeInTheDocument()
      expect(screen.queryByTestId(`quick-filter-${key}`)).not.toBeInTheDocument()
    }
  })

  // 검색 입력 → (디바운스) URL ?q= → 목록 API q 파라미터.
  test('툴바 검색 입력 → ?q= URL 반영 + 이슈 API q 파라미터', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-checklist')
    await user.click(screen.getByRole('textbox', { name: '이슈 필터: 제목·키' }))
    await user.paste('블로그')
    await waitFor(() => expect(paramsOf(location()).get('q')).toBe('블로그'))
    await waitFor(() => expect(api.searches.some((s) => s.get('q') === '블로그')).toBe(true))
  })

  // 상태 필터(할 일) → URL ?status=TODO → API status 파라미터 → 걸러진 결과만 그린다.
  test('상태 필터 「할 일」 → ?status=TODO + API status 파라미터 + DONE 행 사라짐', async () => {
    const api = personalApi([
      createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일작업', status: 'TODO', dueDate: '2020-01-01' }),
      createIssue({ id: 2, projectKey: KEY, number: 2, title: '완료작업', status: 'DONE', dueDate: null }),
    ])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await openQuickFacet(user, 'status')
    await user.click(await screen.findByTestId('facet-value-status-TODO'))
    await waitFor(() => expect(screen.getByTestId('quick-filter-status')).toHaveAttribute('data-active', 'true'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(paramsOf(location()).get('status')).toBe('TODO'))
    await waitFor(() => expect(api.searches.some((s) => s.get('status') === 'TODO')).toBe(true))
    expect(screen.getByTestId('personal-task-row-1')).toHaveTextContent('할일작업')
    await waitFor(() => expect(screen.queryByText('완료작업')).not.toBeInTheDocument())
  })

  // WP-2515: 개인 화면도 검색·필터 결과 건수를 스크린리더용 live region 에 알린다 — 첫 진입은 조용하고, 조건을 바꾸면 총계로 채운다.
  // 개인 목록은 기본 범위(끝난 이슈 숨김·에픽 제외)를 쓰지 않으므로 총계 요청에도 붙지 않는다.
  test('결과 안내 — 첫 진입은 비어 있고 총계 요청도 없다, 검색어를 바꾸면 「이슈 N건」', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '블로그 초안' })])
    const counts: URL[] = []
    // 앞에 끼운다 — 뒤에 두면 단건 조회 `issues/:num` 핸들러가 group-counts 를 먼저 가로챈다.
    api.handlers.unshift(
      http.get(`${BASE}/issues/group-counts`, ({ request }) => {
        counts.push(new URL(request.url))
        return HttpResponse.json({ groupBy: 'priority', groups: [{ key: 'HIGH', count: 4 }] })
      }),
    )
    const { user } = await open(`/projects/${KEY}`, api, 'personal-checklist')
    const region = screen.getByTestId('issue-result-status')
    // toHaveTextContent('') 는 빈 문자열이 부분 일치라 늘 통과한다 — textContent 로 정확히 비어 있음을 본다.
    expect(region.textContent).toBe('')
    expect(counts).toHaveLength(0)
    await user.click(screen.getByRole('textbox', { name: '이슈 필터: 제목·키' }))
    await user.paste('블로그')
    await waitFor(() => expect(region).toHaveTextContent('이슈 4건'))
    const p = counts.at(-1)!.searchParams
    expect(p.get('q')).toBe('블로그')
    expect(p.get('hideInactiveClosed')).toBeNull()
    // 목록이 보내는 topLevel 과 같은 조건으로 센다.
    expect(p.get('topLevel')).toBe('true')
    expect(p.get('excludeEpics')).toBeNull()
  })

  // WP-3381: 필터에 걸린 이슈를 완료해 건수가 달라지면 안내 문구를 새 건수로 맞춘다 — 편집 중 불쑥 읽히지 않게 그 갱신은 off.
  test('결과 안내 — 필터에 걸린 이슈를 완료하면 새 건수로 맞춘다', async () => {
    const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '운동 계획', status: 'TODO', dueDate: null })])
    // 총계는 메모리 db 를 요청의 status 로 걸러 지금 건수를 답한다. 앞에 끼우는 이유는 위 테스트와 같다.
    api.handlers.unshift(
      http.get(`${BASE}/issues/group-counts`, ({ request }) => {
        const status = new URL(request.url).searchParams.get('status')
        const count = [...api.db.values()].filter((i) => !status || status.split(',').includes(i.status)).length
        return HttpResponse.json({ groupBy: 'priority', groups: count ? [{ key: 'MEDIUM', count }] : [] })
      }),
    )
    const { user } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    const region = screen.getByTestId('issue-result-status')
    await openQuickFacet(user, 'status')
    await user.click(await screen.findByTestId('facet-value-status-TODO'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(region.textContent).toBe('이슈 1건'))
    expect(region.getAttribute('aria-live')).toBe('polite')
    await user.click(screen.getByTestId('personal-task-check-1'))
    await waitFor(() => expect(screen.queryByTestId('personal-task-row-1')).not.toBeInTheDocument())
    await waitFor(() => expect(region.textContent).toBe('조건에 맞는 이슈가 없습니다'))
    expect(region.getAttribute('aria-live')).toBe('off')
  })

  // 기본 요청은 서버 체크리스트 정렬(order·mode=due·오늘·주 끝)이고, 그룹=상태로 바꾸면 mode 만 바꿔 1페이지부터 받으며
  // 체크리스트는 마감 섹션 대신 상태 섹션으로 다시 짜인다(섹션 규칙은 personalGrouping 단위 테스트).
  test('기본 요청 order=checklist·mode=due·today·weekEnd, 그룹=상태 → mode=status 1페이지 + 상태 섹션', async () => {
    const api = personalApi([
      createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일A', status: 'TODO', dueDate: '2020-01-01' }),
      createIssue({ id: 2, projectKey: KEY, number: 2, title: '진행B', status: 'IN_PROGRESS', dueDate: null }),
      createIssue({ id: 3, projectKey: KEY, number: 3, title: '완료C', status: 'DONE', dueDate: null }),
    ])
    const { user, location } = await open(`/projects/${KEY}`, api, 'personal-section-overdue')
    const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const now = new Date()
    const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((7 - now.getDay()) % 7))
    const first = api.searches.at(-1)!
    expect([first.get('order'), first.get('mode'), first.get('today'), first.get('weekEnd')]).toEqual([
      'checklist', 'due', ymd(now), ymd(weekEnd),
    ])
    expect(screen.getByTestId('personal-section-overdue')).toHaveTextContent('할일A')
    expect(screen.queryByTestId('personal-section-TODO')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('group-by-trigger'))
    await user.click(await screen.findByTestId('group-by-status'))
    await waitFor(() => expect(paramsOf(location()).get('group')).toBe('status'))
    await waitFor(() => expect(api.searches.at(-1)!.get('mode')).toBe('status'))
    const status = api.searches.at(-1)!
    expect([status.get('cursor'), status.get('today'), status.get('weekEnd')]).toEqual([null, null, null])
    // 상태 묶음 — 프로젝트 상태(시드 id 1·2) 마다 하나(WP-2971).
    expect(await screen.findByTestId('personal-section-status-1')).toHaveTextContent('할일A')
    expect(screen.getByTestId('personal-section-status-2')).toHaveTextContent('진행B')
    expect(screen.queryByTestId('personal-section-overdue')).not.toBeInTheDocument()
  })

  // WP-2971: 같은 범주의 새 상태(검토 대기)는 「진행 중」에 섞이지 않고 자기 묶음이며, 묶음 이름은 상태 이름이다.
  test('그룹=상태에서 새 상태 묶음이 보인다', async () => {
    const api = personalApi(
      [
        createIssue({ id: 2, projectKey: KEY, number: 2, title: '진행B', status: 'IN_PROGRESS' }),
        createIssue({ id: 3, projectKey: KEY, number: 3, title: '검토C', status: 'IN_PROGRESS', statusId: 5, statusName: '검토 대기' }),
      ],
      {
        statuses: [
          { id: 1, name: '할 일', category: 'TODO', position: 0, color: 'GRAY' },
          { id: 2, name: '진행 중', category: 'IN_PROGRESS', position: 1, color: 'BLUE' },
          { id: 5, name: '검토 대기', category: 'IN_PROGRESS', position: 2, color: 'PURPLE' },
          { id: 3, name: '완료', category: 'DONE', position: 3, color: 'GREEN' },
          { id: 4, name: '취소', category: 'CANCELED', position: 4, color: 'GRAY' },
        ],
      },
    )
    await open(`/projects/${KEY}?group=status`, api, 'personal-section-status-5')
    expect(screen.getByTestId('personal-section-status-5')).toHaveTextContent('검토 대기')
    expect(screen.getByTestId('personal-section-status-5')).toHaveTextContent('검토C')
    expect(screen.getByTestId('personal-section-status-2')).not.toHaveTextContent('검토C')
  })

  // WP-2971 리뷰 후속: 상태 목록이 오기 전엔 범주 묶음(「진행 중」)으로 그렸다가 상태 묶음으로 바뀌며 행이 튀었다 — 목록을 기다린다.
  test('그룹=상태는 상태 목록이 올 때까지 로딩으로 두고 범주 묶음을 먼저 그리지 않는다', async () => {
    let release!: () => void
    const statusesGate = new Promise<void>((r) => (release = r))
    const api = personalApi(
      [createIssue({ id: 3, projectKey: KEY, number: 3, title: '검토C', status: 'IN_PROGRESS', statusId: 5, statusName: '검토 대기' })],
      {
        statusesGate,
        statuses: [
          { id: 1, name: '할 일', category: 'TODO', position: 0, color: 'GRAY' },
          { id: 5, name: '검토 대기', category: 'IN_PROGRESS', position: 1, color: 'PURPLE' },
          { id: 3, name: '완료', category: 'DONE', position: 2, color: 'GREEN' },
        ],
      },
    )
    await open(`/projects/${KEY}?group=status`, api, 'personal-loading')
    // 이슈 목록은 이미 받았다 — 그래도 상태 목록 전에는 묶지 않는다.
    await waitFor(() => expect(api.searches.some((p) => p.get('mode') === 'status')).toBe(true))
    // 이슈 응답이 화면에 닿을 틈을 준다 — 「무엇이 그려지지 않음」을 보는 부재 확인이라 조건 대기로 바꿀 수 없다.
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(screen.getByTestId('personal-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('personal-section-IN_PROGRESS')).not.toBeInTheDocument()
    release()
    expect(await screen.findByTestId('personal-section-status-5')).toHaveTextContent('검토C')
    expect(screen.queryByTestId('personal-section-IN_PROGRESS')).not.toBeInTheDocument()
  })
})

describe('빈 상태(#252·WP-918)', () => {
  // 검색어로 0건 → 필터 0건 안내 + 필터 지우기(빠른 추가 유도 없음). 필터 지우기는 검색어만 지우고 그룹은 남긴다.
  test('검색어 0건 → 필터 0건 빈 상태, 필터 지우기는 q 만 지우고 group 은 남긴다', async () => {
    const api = personalApi([])
    const { user, location } = await open(`/projects/${KEY}?q=zzz없는검색어&group=priority`, api, 'personal-empty-filter')
    expect(screen.getByTestId('personal-empty-filter')).toHaveTextContent('일치하는 작업이 없습니다')
    expect(screen.queryByTestId('personal-empty-create')).not.toBeInTheDocument()
    expect(screen.getByTestId('personal-empty-reset')).toHaveTextContent('필터 지우기') // WP-2086: 라벨 통일
    await user.click(screen.getByTestId('personal-empty-reset'))
    await waitFor(() => expect(paramsOf(location()).get('q')).toBeNull())
    expect(paramsOf(location()).get('group')).toBe('priority')
  })

  // WP-2125: 검색어를 치고 300ms 안에 「필터 지우기」를 눌러도 대기 중이던 q 쓰기가 지운 뒤 되살아나지 않는다.
  test('검색어를 치자마자 필터 지우기를 눌러도 300ms 뒤 q 가 되살아나지 않는다', async () => {
    const api = personalApi([])
    const { user, location } = await open(`/projects/${KEY}?status=CANCELED&group=priority`, api, 'personal-empty-filter')
    await user.click(screen.getByRole('textbox', { name: '이슈 필터: 제목·키' }))
    await user.paste('결제')
    await user.click(screen.getByTestId('personal-empty-reset'))
    await waitFor(() => expect(paramsOf(location()).get('status')).toBeNull())
    await new Promise((r) => setTimeout(r, 500))
    expect(paramsOf(location()).get('q')).toBeNull()
  })

  // 상태 필터로 0건 — 필터 지우기는 status 만 지우고 그룹은 남긴다.
  test('상태 「취소」로 거른 결과가 0건이면 필터 0건 빈 상태, 필터 지우기는 status 만 지운다', async () => {
    const api = personalApi([])
    const { user, location } = await open(`/projects/${KEY}?status=CANCELED&group=priority`, api, 'personal-empty-filter')
    expect(screen.getByTestId('personal-empty-filter')).toHaveTextContent('일치하는 작업이 없습니다')
    expect(screen.queryByTestId('personal-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('personal-empty-create')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('personal-empty-reset'))
    await waitFor(() => expect(paramsOf(location()).get('status')).toBeNull())
    expect(paramsOf(location()).get('group')).toBe('priority')
  })

  // 담당자 「미지정」(assignee=null)만 걸린 0건도 필터 0건 — 프로젝트 목록 판정(includeUnassigned)과 같게.
  test('담당자 미지정 필터만 걸린 0건 → 필터 0건 빈 상태', async () => {
    const api = personalApi([])
    await open(`/projects/${KEY}?assignee=null`, api, 'personal-empty-filter')
    expect(screen.getByTestId('personal-empty-filter')).toHaveTextContent('일치하는 작업이 없습니다')
    expect(screen.queryByTestId('personal-empty-create')).not.toBeInTheDocument()
  })

  // 주소로 걸려 온 보고자 조건(WP-2320)만으로 0건이어도 필터 0건 — 개인 화면엔 보고자 칩이 없지만 걸린 조건은 「더 보기」에 남아 풀 수 있다.
  test('보고자 필터만 걸린 0건 → 필터 0건 빈 상태', async () => {
    const api = personalApi([])
    await open(`/projects/${KEY}?reporter=99`, api, 'personal-empty-filter')
    expect(screen.getByTestId('personal-empty-filter')).toHaveTextContent('일치하는 작업이 없습니다')
    expect(screen.queryByTestId('personal-empty-create')).not.toBeInTheDocument()
  })

  // 필터 없는 빈 프로젝트 → 데이터 없음 안내 + 빠른 추가(헤더와 같은 대화상자).
  test('필터 없는 빈 프로젝트 → 데이터 없음 빈 상태 + 빠른 추가가 대화상자를 연다', async () => {
    const api = personalApi([])
    const { user } = await open(`/projects/${KEY}`, api, 'personal-empty')
    expect(screen.getByTestId('personal-empty')).toHaveTextContent('작업이 없습니다')
    expect(screen.queryByTestId('personal-empty-filter')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('personal-empty-create'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})

// WP-3383 — 취소한 작업은 체크리스트 맨 아래 접힌 「취소 n」에 늘 보이고, 앞 버튼으로 할 일로 되돌린다.
describe('취소 묶음(WP-3383)', () => {
  const todo = createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일작업', status: 'TODO', statusId: 1 })
  const done = createIssue({ id: 2, projectKey: KEY, number: 2, title: '완료작업', status: 'DONE', statusId: 3 })
  const canceled = createIssue({ id: 3, projectKey: KEY, number: 3, title: '취소작업', status: 'CANCELED', statusId: 4 })
  const section = () => screen.getByTestId('personal-section-canceled')
  // 이름을 건수까지로 좁힌다 — 펼치면 「취소작업」 제목 버튼도 「취소」로 시작한다.
  const toggle = () => within(section()).getByRole('button', { name: /^취소( \d+)?$/ })

  test('완료 바로 아래에 접힌 채 건수를 보이고, 누르면 취소 행이 보인다', async () => {
    const { user } = await open(`/projects/${KEY}`, personalApi([todo, done, canceled]), 'personal-section-canceled')
    expect(screen.getByTestId('personal-section-done').nextElementSibling).toBe(section())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('personal-section-count-canceled')).toHaveTextContent(/^1$/)
    expect(screen.queryByTestId('personal-task-row-3')).not.toBeInTheDocument()
    await user.click(toggle())
    expect(within(section()).getByTestId('personal-task-row-3')).toHaveTextContent('취소작업')
  })

  test('취소가 없으면 묶음이 없다', async () => {
    await open(`/projects/${KEY}`, personalApi([todo, done]), 'personal-section-done')
    expect(screen.queryByTestId('personal-section-canceled')).not.toBeInTheDocument()
  })

  test.each(['statusId=4', 'status=CANCELED'])('?%s 로 거르면 펼쳐진 채 보이고, 누르면 접힌다', async (query) => {
    const { user } = await open(`/projects/${KEY}?${query}`, personalApi([todo, canceled]), 'personal-section-canceled')
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByTestId('personal-task-row-3')).toBeInTheDocument()
    expect(screen.queryByTestId('personal-empty-filter')).not.toBeInTheDocument()
    await user.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('personal-task-row-3')).not.toBeInTheDocument()
  })

  test('필터로 펼쳐진 것을 접고 필터를 지우면 접힌 채, 다시 켜면 펼쳐진다', async () => {
    const { user } = await open(`/projects/${KEY}?status=CANCELED`, personalApi([todo, canceled]), 'personal-section-canceled')
    await user.click(toggle())
    await user.click(screen.getByRole('button', { name: '필터 지우기' }))
    await screen.findByTestId('personal-task-row-1')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    await goSearch('?status=CANCELED')
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-expanded', 'true'))
  })

  // 손으로 접지 않아도 필터를 지우면 기본(접힘)으로 돌아간다.
  test('필터로 펼쳐진 채 필터를 지우면 접힌다', async () => {
    const { user } = await open(`/projects/${KEY}?status=CANCELED`, personalApi([todo, canceled]), 'personal-section-canceled')
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-expanded', 'true'))
    await user.click(screen.getByRole('button', { name: '필터 지우기' }))
    await screen.findByTestId('personal-task-row-1')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  })

  test.each(['status', 'priority'])('group=%s 에서도 취소는 「취소」 묶음에만 있고 다른 묶음 건수에 들지 않는다', async (group) => {
    const { user } = await open(`/projects/${KEY}?group=${group}`, personalApi([todo, canceled]), 'personal-section-canceled')
    const key = group === 'status' ? 'status-1' : 'MID'
    expect(screen.getByTestId(`personal-section-count-${key}`)).toHaveTextContent(/^1$/)
    await user.click(toggle())
    expect(within(section()).getByTestId('personal-task-row-3')).toBeInTheDocument()
    expect(screen.getAllByTestId('personal-task-row-3')).toHaveLength(1)
  })

  test('취소 행의 되돌리기는 status=TODO 를 한 번 보내고 행이 위 섹션으로 옮겨 간다', async () => {
    const api = personalApi([canceled])
    const { user } = await open(`/projects/${KEY}`, api, 'personal-section-canceled')
    await user.click(toggle())
    await user.click(screen.getByTestId('personal-task-check-3'))
    await waitFor(() =>
      expect(within(screen.getByTestId('personal-section-noDue')).getByTestId('personal-task-row-3')).toBeInTheDocument(),
    )
    expect(api.patches).toEqual([{ number: 3, body: { status: 'TODO' } }])
    expect(screen.queryByTestId('personal-section-canceled')).not.toBeInTheDocument()
  })

  test('취소만 있는 프로젝트는 빈 상태 대신 「취소」 묶음을 보인다', async () => {
    await open(`/projects/${KEY}`, personalApi([canceled]), 'personal-section-canceled')
    expect(screen.queryByTestId('personal-empty')).not.toBeInTheDocument()
  })

  test('다음 페이지가 남으면 「완료」 건수는 보이고 「취소」 건수는 숨긴다', async () => {
    await open(`/projects/${KEY}`, personalApi([done, canceled], { nextCursor: 'c1' }), 'personal-section-canceled')
    expect(screen.getByTestId('personal-section-count-done')).toHaveTextContent(/^1$/)
    expect(screen.queryByTestId('personal-section-count-canceled')).not.toBeInTheDocument()
  })
})

// WP-3383 — 개인 보드의 취소 컬럼은 상태 필터에 취소가 있을 때만 보이고, 낭독 건수도 보이는 범위를 센다.
describe('보드의 취소 컬럼과 건수 안내(WP-3383)', () => {
  const todo = createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일카드', status: 'TODO', statusId: 1, priority: 'HIGH' })
  const canceled = createIssue({ id: 4, projectKey: KEY, number: 4, title: '취소카드', status: 'CANCELED', statusId: 4, priority: 'HIGH' })

  /** 건수 안내의 총계 요청(우선순위 group-counts)을 모으는 개인 화면 API — 총계는 4건으로 답한다. */
  function countingApi() {
    const api = personalApi([todo, canceled])
    const counts: URLSearchParams[] = []
    // 앞에 끼운다 — 뒤에 두면 단건 조회 `issues/:num` 핸들러가 group-counts 를 먼저 가로챈다.
    api.handlers.unshift(
      http.get(`${BASE}/issues/group-counts`, ({ request }) => {
        const params = new URL(request.url).searchParams
        if (params.get('groupBy') !== 'priority') return HttpResponse.json({ groupBy: params.get('groupBy'), groups: [] })
        counts.push(params)
        return HttpResponse.json({ groupBy: 'priority', groups: [{ key: 'HIGH', count: 4 }] })
      }),
    )
    return { api, counts }
  }
  const region = () => screen.getByTestId('issue-result-status')
  /** 「일어나지 않음」을 볼 때 잠깐 기다린다 — 요청·채우기 타이머가 돌 시간을 준다. */
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 100)))

  test.each(['statusId=4', 'status=CANCELED'])('보드를 ?%s 로 거르면 취소 컬럼에 취소 카드가 보인다', async (query) => {
    await open(`/projects/${KEY}?view=board&${query}`, personalApi([todo, canceled]), 'issue-card-4')
    expect(within(screen.getByTestId('board-col-4')).getByTestId('issue-card-4')).toBeInTheDocument()
  })

  test('「할 일」과 「취소」를 함께 고르면 두 컬럼에 각각 카드가 보인다', async () => {
    await open(`/projects/${KEY}?view=board&statusId=1,4`, personalApi([todo, canceled]), 'issue-card-4')
    await waitFor(() => expect(within(screen.getByTestId('board-col-1')).getByTestId('issue-card-1')).toBeInTheDocument())
    expect(within(screen.getByTestId('board-col-4')).getByTestId('issue-card-4')).toBeInTheDocument()
  })

  test('우선순위 스윔레인도 취소 필터면 취소 열이 생긴다', async () => {
    await open(`/projects/${KEY}?view=board&group=priority&status=CANCELED`, personalApi([todo, canceled]), 'issue-card-4')
    expect(within(screen.getByTestId('board-lane-HIGH-col-4')).getByTestId('issue-card-4')).toBeInTheDocument()
  })

  test('필터를 지우면 취소 컬럼이 사라진다', async () => {
    await open(`/projects/${KEY}?view=board&statusId=4`, personalApi([todo, canceled]), 'issue-card-4')
    await goSearch('?view=board')
    await screen.findByTestId('issue-card-1')
    expect(screen.queryByTestId('board-col-4')).not.toBeInTheDocument()
  })

  test('체크리스트에서 조건을 바꾸면 취소를 빼지 않고 센다', async () => {
    const { api, counts } = countingApi()
    await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await goSearch('?priority=HIGH')
    await waitFor(() => expect(region()).toHaveTextContent('이슈 4건'))
    expect(counts.at(-1)!.get('status')).toBeNull()
  })

  test('보드에서 조건을 바꾸면 취소를 빼고 센다', async () => {
    const { api, counts } = countingApi()
    await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    await goSearch('?view=board&priority=HIGH')
    await waitFor(() => expect(region()).toHaveTextContent('이슈 4건'))
    expect(counts.at(-1)!.get('status')).toBe('TODO,IN_PROGRESS,DONE')
  })

  test.each([
    ['status=CANCELED', 'status', 'CANCELED'],
    ['statusId=4', 'statusId', '4'],
  ])('보드에서 ?%s 를 켜면 0건이 아니라 받은 건수를 알린다', async (query, param, value) => {
    const { api, counts } = countingApi()
    await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    await goSearch(`?view=board&${query}`)
    await waitFor(() => expect(region()).toHaveTextContent('이슈 4건'))
    expect(counts.at(-1)!.get(param)).toBe(value)
    if (param === 'statusId') expect(counts.at(-1)!.get('status')).toBeNull()
  })

  test('취소가 걸린 보드 주소로 바로 들어오면 건수를 읽지도 요청하지도 않는다', async () => {
    const { api, counts } = countingApi()
    await open(`/projects/${KEY}?view=board&statusId=4`, api, 'issue-card-4')
    await settle()
    expect(region().textContent).toBe('')
    expect(counts).toHaveLength(0)
  })

  test('체크리스트와 보드만 오가면 건수를 읽지도 요청하지도 않는다', async () => {
    const { api, counts } = countingApi()
    const { user } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    await user.click(screen.getByRole('button', { name: '보드' }))
    await screen.findByTestId('issue-card-1')
    await settle()
    expect(region().textContent).toBe('')
    await user.click(screen.getByRole('button', { name: '체크리스트' }))
    await screen.findByTestId('personal-task-row-1')
    await settle()
    expect(region().textContent).toBe('')
    expect(counts).toHaveLength(0)
  })
})

// WP-2636 — 보드 위 「AI 위임 작업」 띠. 보드 쿼리는 exclude, 띠 쿼리는 only 라 위임 작업은 컬럼이 아니라 띠에만 나온다.
// (모바일 접힘은 파일당 뷰포트 하나라 AiDelegationBoxMobile.test.tsx 가 맡는다. 보드 높이·스크롤 기하는 E2E @layout.)
describe('보드 AI 위임 띠(WP-2636)', () => {
  const human = createIssue({ id: 1, projectKey: KEY, number: 1, title: '내 할일', status: 'TODO' })
  const ai = createIssue({ id: 2, projectKey: KEY, number: 2, title: 'AI 가 맡은 일', status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork({ state: 'WORKING' })] })

  test('위임 작업은 띠에만, 컬럼에는 사람 작업만 — 보드 요청은 exclude, 띠 요청은 only', async () => {
    const api = personalApi([human, ai])
    const seen: (string | null)[] = []
    const { user, location } = await open(`/projects/${KEY}?view=board`, api, 'ai-delegation-box')
    await waitFor(() => expect(screen.getByTestId('board-col-1')).toHaveTextContent('내 할일'))
    const box = screen.getByTestId('ai-delegation-box')
    expect(within(box).getByTestId('ai-box-row-2')).toHaveTextContent('AI 가 맡은 일')
    expect(screen.queryByTestId('issue-card-2')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-col-2')).not.toHaveTextContent('AI 가 맡은 일')
    // 보드 컬럼 쿼리(searches 는 only 가 아닌 요청)는 모두 exclude 를 싣는다.
    for (const p of api.searches) seen.push(p.get('aiDelegation'))
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((v) => v === 'exclude')).toBe(true)
    // 띠 카드 클릭 → 보드 카드와 같은 ?task=N&view=board
    await user.click(within(box).getByTestId('ai-box-row-2'))
    await waitFor(() => expect(paramsOf(location()).get('task')).toBe('2'))
    expect(paramsOf(location()).get('view')).toBe('board')
  })

  // 담당 변경 뒤 무효화(['issues','search',pk] 접두)가 상자·본 쿼리 모두에 닿아 행이 옮겨 간다 — 상자 쿼리 키가 접두 밖으로 나가면 실패한다.
  test('AI 담당을 추가하면 컬럼 → 띠, 해제하면 띠 → 컬럼으로 옮겨 간다(무효화 → 재조회)', async () => {
    const api = personalApi([human])
    const { queryClient } = await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    expect(screen.queryByTestId('ai-delegation-box')).not.toBeInTheDocument()
    api.db.get(1)!.assignees = [agentWorker]
    await act(() => queryClient.invalidateQueries({ queryKey: ['issues', 'search', KEY] }))
    await waitFor(() => expect(screen.getByTestId('ai-box-row-1')).toBeInTheDocument())
    expect(screen.queryByTestId('issue-card-1')).not.toBeInTheDocument()
    api.db.get(1)!.assignees = []
    await act(() => queryClient.invalidateQueries({ queryKey: ['issues', 'search', KEY] }))
    await waitFor(() => expect(screen.getByTestId('issue-card-1')).toBeInTheDocument())
    expect(screen.queryByTestId('ai-box-row-1')).not.toBeInTheDocument()
  })

  test('체크리스트도 같다 — AI 담당 추가 시 본 목록 행이 상자로 옮겨 간다', async () => {
    const api = personalApi([human])
    const { queryClient } = await open(`/projects/${KEY}`, api, 'personal-task-row-1')
    api.db.get(1)!.assignees = [agentWorker]
    await act(() => queryClient.invalidateQueries({ queryKey: ['issues', 'search', KEY] }))
    await waitFor(() => expect(screen.getByTestId('ai-box-row-1')).toBeInTheDocument())
    expect(screen.queryByTestId('personal-task-row-1')).not.toBeInTheDocument()
  })

  test('위임 작업이 0건이면 띠가 없고 보드는 그대로다', async () => {
    const api = personalApi([human])
    await open(`/projects/${KEY}?view=board`, api, 'issue-card-1')
    expect(screen.queryByTestId('ai-delegation-box')).not.toBeInTheDocument()
  })

  test('그룹 보드(우선순위)도 exclude 로 부른다', async () => {
    const api = personalApi([human, ai])
    await open(`/projects/${KEY}?view=board&group=priority`, api, 'ai-delegation-box')
    await waitFor(() => expect(screen.getByTestId('issue-card-1')).toBeInTheDocument())
    expect(screen.queryByTestId('issue-card-2')).not.toBeInTheDocument()
    expect(api.searches.every((p) => p.get('aiDelegation') === 'exclude')).toBe(true)
  })
})

// WP-2636 — 상자 쿼리가 대기 중인 동안 본 목록이 0건이어도 빈 상태가 깜빡이지 않는다.
test('상자 쿼리 대기 중에는 본 목록이 비어도 빈 상태 없이 로딩을 보인다', async () => {
  const api = personalApi([])
  api.handlers.unshift(
    http.get(`${BASE}/issues`, async ({ request }) => {
      if (new URL(request.url).searchParams.get('aiDelegation') !== 'only') return undefined
      await delay(800)
      return HttpResponse.json(createIssueSearchResponse([]))
    }),
  )
  await open(`/projects/${KEY}`, api, 'personal-loading')
  expect(screen.queryByTestId('personal-empty')).not.toBeInTheDocument()
  // 상자 응답이 오면 그제야 빈 상태.
  expect(await screen.findByTestId('personal-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('personal-loading')).not.toBeInTheDocument()
})

// WP-2638 회귀 방지 — 변경 전에 만든 켜진 on: assigned 정의가 개인 프로젝트에 남아 있어도 개인 작업 상세는
// 워크플로우 안내(assign-start-hint)·assign-preview·「AI 작업 단계」 그룹을 그리지 않고 워크플로우 목록도 묻지 않는다.
test('개인 작업 상세는 남은 켜진 assigned 정의가 있어도 워크플로우 안내·미리보기·목록 요청이 없다 (WP-2638)', async () => {
  const members = [
    { userId: 1, username: 'me', name: '나', kind: 'HUMAN', isActive: true, role: 'OWNER' },
    { userId: 3, username: 'my-ai', name: '개발AI', kind: 'AGENT', isActive: true, role: 'MEMBER' },
  ]
  const api = personalApi([createIssue({ projectKey: KEY, number: 1, title: '남은 정의' })], { members })
  const hits: string[] = []
  const leftover = [{ id: 5, name: '남은 정의', enabled: true, activeVersionNo: 7, draftChanged: false, assignedStart: true }]
  // 남은 정의를 돌려주는 워크플로우 목록·미리보기 — 불린 요청만 기록한다(불리면 안 된다).
  api.handlers.unshift(
    http.get('/api/v1/projects/:id/workflows', ({ request }) => {
      hits.push(new URL(request.url).pathname)
      return HttpResponse.json(leftover)
    }),
    http.post('/api/v1/issues/:id/workflow/assign-preview', ({ request }) => {
      hits.push(new URL(request.url).pathname)
      return HttpResponse.json({ start: { workflowId: 5, workflowName: '남은 정의', stageName: '개발' }, blocked: null, active: false, startRoles: [] })
    }),
  )
  const { user } = await open(`/projects/${KEY}?task=1`, api, 'personal-task-modal')
  await user.click(await screen.findByTestId('assignee-picker-trigger'))
  await user.click(await screen.findByRole('checkbox', { name: '개발AI' }))
  await new Promise((r) => setTimeout(r, 150))
  expect(screen.queryByTestId('assign-start-hint')).not.toBeInTheDocument()
  // 개인 작업 모달은 레일을 쓰지 않는다 — 되살림 가드
  expect(screen.queryByTestId('property-group-ai')).not.toBeInTheDocument()
  expect(hits).toEqual([])
})
