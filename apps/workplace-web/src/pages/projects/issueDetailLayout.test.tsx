// 이슈 상세 레이아웃(#343·WP-272·WP-944·#798·#823) — 페이지 테스트(WP-980).
// 속성 그룹 접힘·배지, 보고자 표시·바꾸기(PUT·넘기기 확인), 첨부 스트립·드라이브 공간 1회 조회, 브레드크럼 이동,
// 본문 컨테이너 클래스, 본문 편집 beforeunload 경고는 브라우저 없이 판정되므로 e2e/pages/projects/issue-detail-layout.spec.ts 에서 옮겼다.
// 그 spec 에는 탭 배선(@wiring)·탭 전환 뒤 초안 유지(@input)·채팅 드로워 Esc 닫기(브라우저 history, @platform)·폭별 배치(@layout)가 남는다.
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { setRichBody } from '@/test/kits/projects/issueDetailRef'
import { issueDetailHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { IssueDetailResponse } from '@/types/issue'
import type { LabelSummary } from '@/types/label'

import { createAttachment } from '../../../e2e/factories/attachment.factory'
import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createMember } from '../../../e2e/factories/project.factory'

const KEY = 'PROJ'
const BASE = `/api/v1/projects/${KEY}/issues/1`

/** 요약·상세 필드를 덮어쓴 상세 응답. */
function detailWith(summary: Parameters<typeof createIssue>[0] = {}, rest: Partial<IssueDetailResponse> = {}) {
  return createIssueDetail({ summary: createIssue({ projectKey: KEY, ...summary }), ...rest })
}

describe('속성 레일 3그룹', () => {
  test('분류·관계 그룹은 기본 접힘이고 개수 배지를 보이며, 헤더를 누르면 펼친다', async () => {
    const labels: LabelSummary[] = [{ id: 1, name: 'bug', colorToken: 'RED' }]
    const { user } = await openIssueDetail({ key: KEY, detail: detailWith({ labels }) })
    expect(screen.getByTestId('property-group-status-people')).toBeInTheDocument()
    expect(screen.getByTestId('issue-status-select')).toBeInTheDocument()
    const classGroup = screen.getByTestId('property-group-classification')
    expect(screen.queryByTestId('issue-labels')).not.toBeInTheDocument()
    expect(within(classGroup).getByTestId('property-group-badge')).toHaveTextContent('1')
    await user.click(within(classGroup).getByRole('button', { name: /분류/ }))
    expect(await screen.findByTestId('issue-labels')).toBeInTheDocument()
  })
})

describe('AI 작업 단계 배선 (WP-1989)', () => {
  test('워크플로우가 켜진 프로젝트의 실행 있는 이슈는 레일 「AI」 그룹 안 「작업 단계」 절에 단계가 보인다', async () => {
    const requested: string[] = []
    await openIssueDetail({
      key: KEY,
      detail: detailWith({ id: 100 }),
      handlers: [
        http.get('/api/v1/issues/:id/workflow', ({ params }) => {
          requested.push(String(params.id))
          return HttpResponse.json({
            runId: 5, status: 'WAITING', revision: 1, workflowId: 3, versionNo: 2,
            currentNode: { key: 'ask', name: '질문 답변', type: 'human_task', roleKey: null, assignees: [{ id: 1, username: 'admin', name: '관리자', kind: 'HUMAN' }], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
            outcomes: [],
            path: [{ key: 'triage', name: '분류', outcome: 'done', actor: null, enteredAt: new Date().toISOString(), leftAt: new Date().toISOString() }],
            remainingNodeKeys: [], context: {},
          })
        }),
        http.get('/api/v1/projects/1/workflows', () =>
          HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
        http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
      ],
    })
    const group = await screen.findByTestId('ai-group-workflow')
    expect(within(group).getByText('작업 단계')).toBeInTheDocument()
    // 정의 버전은 못 읽는다(404) — 실행이 준 이름으로 떨어진다(리뷰 ③): 키가 아니라 path 의 단계 이름이 보인다(지나온 점은 ✓ 아이콘, 글자 접두 없음).
    expect(await within(group).findByText('분류')).toBeInTheDocument()
    // 이슈 id(summary.id)로 조회한다 — 번호(1)가 아니다.
    expect(requested).toContain('100')
    // 지금 단계 담당이 나(로그인 사용자)이므로 상세 본문 위에 「내 차례」 배너가 보인다(배선: meId=user.id).
    expect(await screen.findByTestId('issue-workflow-banner')).toBeInTheDocument()
    // WP-2806: 상세 응답 직후 미리 받은 조회와 useIssueWorkflow 가 같은 키를 쓰므로 워크플로우 요청은 정확히 1건이다(중복 요청 없음).
    expect(requested.filter((id) => id === '100')).toHaveLength(1)
  })
})

describe('데스크톱 레일 AI 그룹 (WP-2999)', () => {
  /** 실행 중 워크플로우 핸들러 — 「작업 단계」 절이 그려지도록 실행과 프로젝트 워크플로우 정의를 준다. */
  const runningHandlers = [
    http.get('/api/v1/issues/:id/workflow', () =>
      HttpResponse.json({
        runId: 5, status: 'WAITING', revision: 1, workflowId: 3, versionNo: 2,
        currentNode: { key: 'ask', name: '질문 답변', type: 'human_task', roleKey: null, assignees: [], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
        outcomes: [], path: [], remainingNodeKeys: [], context: {},
      })),
    http.get('/api/v1/projects/1/workflows', () =>
      HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
    http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
  ]

  test('상태·담당 바로 아래 AI 그룹이 있고 안에 작업 단계 → AI에게 맡기기 → AI 제안 받기 순서다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({ id: 100 }), handlers: runningHandlers })
    const ai = await screen.findByTestId('property-group-ai')
    await within(ai).findByTestId('ai-group-workflow')
    const rail = screen.getByTestId('property-rail')
    expect(Array.from(rail.querySelectorAll<HTMLElement>('[data-testid^="property-group-"]')).map((el) => el.dataset.testid).filter((id) => !id?.startsWith('property-group-badge'))).toEqual([
      'property-group-status-people', 'property-group-ai', 'property-group-planning',
      'property-group-classification', 'property-group-relations', 'property-group-custom-fields',
    ])
    expect(Array.from(ai.querySelectorAll<HTMLElement>('[data-testid^="ai-group-"]')).map((el) => el.dataset.testid)).toEqual([
      'ai-group-workflow', 'ai-group-handoff', 'ai-group-classify',
    ])
    // AI 제안 단추는 화면에 하나뿐이고 상태·담당 그룹 안에는 없다.
    expect(screen.getAllByTestId('ai-classify-btn')).toHaveLength(1)
    expect(within(screen.getByTestId('property-group-status-people')).queryByTestId('ai-classify-btn')).not.toBeInTheDocument()
    expect(screen.queryByTestId('property-group-workflow')).not.toBeInTheDocument()
    expect(screen.queryByTestId('property-group-ai-handoff')).not.toBeInTheDocument()
  })

  test('워크플로우를 쓰지 않는 이슈면 작업 단계 절이 없다', async () => {
    await openIssueDetail({
      key: KEY,
      detail: detailWith({ id: 100 }),
      handlers: [
        http.get('/api/v1/issues/:id/workflow', () => new HttpResponse(null, { status: 204 })),
        http.get('/api/v1/projects/1/workflows', () => HttpResponse.json([])),
      ],
    })
    const ai = await screen.findByTestId('property-group-ai')
    expect(await within(ai).findByTestId('ai-group-handoff')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument()
    expect(Array.from(ai.querySelectorAll<HTMLElement>('[data-testid^="ai-group-"]'))[0].dataset.testid).toBe('ai-group-handoff')
  })

  test('편집 권한이 없으면 AI 제안 받기 절이 없다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({ id: 100 }, { viewerCanEditWorkflow: false }) })
    const ai = await screen.findByTestId('property-group-ai')
    expect(await within(ai).findByTestId('ai-group-handoff')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-group-classify')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-classify-btn')).not.toBeInTheDocument()
    await waitFor(() => expect(within(ai).getByTestId('task-recurrence-trigger')).toBeDisabled())
  })

  test('AI 그룹을 접으면 다시 열어도 접혀 있다', async () => {
    const { user } = await openIssueDetail({ key: KEY, detail: detailWith({ id: 100 }) })
    const ai = await screen.findByTestId('property-group-ai')
    expect(await within(ai).findByTestId('ai-group-handoff')).toBeInTheDocument()
    await user.click(within(ai).getByRole('button', { name: 'AI' }))
    await waitFor(() => expect(screen.queryByTestId('ai-group-handoff')).not.toBeInTheDocument())
    expect(localStorage.getItem('issue-rail:ai')).not.toBeNull()
    // 다시 열기를 흉내 낸다(localStorage 는 같은 테스트 안이라 남는다)
    cleanup()
    await openIssueDetail({ key: KEY, detail: detailWith({ id: 100 }) })
    await screen.findByTestId('property-group-ai')
    expect(screen.queryByTestId('ai-group-handoff')).not.toBeInTheDocument()
  })
})

describe('워크플로우 미리 받기 순서 (WP-2806)', () => {
  test('issueDetail_workflowFetchStartsBeforeBannerObserverMounts', async () => {
    const me = { id: 1, username: 'admin', name: '관리자', kind: 'HUMAN' as const }
    const view = {
      runId: 5, status: 'WAITING', revision: 1, workflowId: 3, versionNo: 2,
      currentNode: { key: 'ask', name: '질문 답변', type: 'human_task', roleKey: null, assignees: [me], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
      outcomes: [], path: [], remainingNodeKeys: [], context: {},
    }
    const detailHandlers = issueDetailHandlers({ key: KEY, detail: detailWith({ id: 100 }) })
    const page = renderPage(`/projects/${KEY}/issues/1`, {
      handlers: [
        http.get('/api/v1/issues/:id/workflow', () => HttpResponse.json(view)),
        http.get('/api/v1/projects/1/workflows', () =>
          HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
        http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
        ...detailHandlers,
      ],
    })
    // 캐시 이벤트를 렌더 직후(상세 응답 전)에 구독한다 — 워크플로우 조회의 「처음 관찰자가 붙는 순간」 상태를 기록한다.
    // 미리 받기가 있으면 그 순간 이미 요청이 나가 있거나(fetching) 값이 있다. 없으면 관찰자가 붙은 뒤에야 요청이 시작돼 idle 이다.
    const stateAtFirstObserver: Array<{ fetchStatus: string; hasData: boolean }> = []
    page.queryClient.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey
      if (key[0] !== 'issue-workflow' || key[1] !== 100) return
      if (event.type === 'observerAdded' && stateAtFirstObserver.length === 0) {
        stateAtFirstObserver.push({ fetchStatus: event.query.state.fetchStatus, hasData: event.query.state.data !== undefined })
      }
    })
    expect(await screen.findByTestId('issue-workflow-banner', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(stateAtFirstObserver).toHaveLength(1)
    expect(stateAtFirstObserver[0].fetchStatus === 'fetching' || stateAtFirstObserver[0].hasData).toBe(true)
  })
})

describe('워크플로우 배너 넘긴 뒤 초점 (WP-2055)', () => {
  test('issueDetail_movedAway_focusesTitle', async () => {
    const me = { id: 1, username: 'admin', name: '관리자', kind: 'HUMAN' as const }
    let moved = false
    const view = () => ({
      runId: 5, status: 'WAITING', revision: moved ? 2 : 1, workflowId: 3, versionNo: 2,
      currentNode: { key: 'ask', name: '질문 답변', type: 'human_task', roleKey: null, assignees: [moved ? { ...me, id: 2, name: '남' } : me], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
      outcomes: [{ key: 'done', to: 'end', requireComment: false, requiredOutputs: [], assigneeRequired: false, candidateAssignees: [] }],
      path: [], remainingNodeKeys: [], context: {},
    })
    const { user } = await openIssueDetail({
      key: KEY,
      detail: detailWith({ id: 100 }),
      handlers: [
        http.get('/api/v1/issues/:id/workflow', () => HttpResponse.json(view())),
        http.post('/api/v1/issues/:id/workflow/move', () => {
          moved = true
          return HttpResponse.json(view())
        }),
        http.get('/api/v1/projects/1/workflows', () =>
          HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
        http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
      ],
    })
    const banner = await screen.findByTestId('issue-workflow-banner')
    await user.click(within(banner).getByRole('button', { name: 'done' }))
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })
})

// 조치 필요 배너 배선(WP-2362) — 멈춘 실행이면 상세 본문 위에 배너, 권한·닫힘 규칙은 카드와 같다.
describe('워크플로우 조치 필요 배너 배선 (WP-2362)', () => {
  const suspendedView = {
    runId: 5, status: 'SUSPENDED', revision: 3, workflowId: 3, versionNo: 2,
    currentNode: {
      key: 'dev', name: '개발', type: 'task', roleKey: null, assignees: [], enteredAt: new Date().toISOString(), nodeRunStatus: 'BLOCKED', instructions: null,
      suspendReason: { rule: 'UNRESPONSIVE', message: '30분 동안 작업을 시작하지 않았습니다' },
    },
    outcomes: [], path: [], remainingNodeKeys: [], context: {},
  }
  const wfHandlers = [
    http.get('/api/v1/issues/:id/workflow', () => HttpResponse.json(suspendedView)),
    http.get('/api/v1/projects/1/workflows', () =>
      HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false }])),
    http.get('/api/v1/workflows/3/versions/2', () => HttpResponse.json({}, { status: 404 })),
  ]

  test('멈춘 실행이면 조치 필요 배너와 「조치」 단추가 보이고, 사람 차례 배너는 없다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({ id: 100 }), handlers: wfHandlers })
    const banner = await screen.findByTestId('issue-workflow-suspended-banner')
    expect(within(banner).getByText(/개발 — 조치 필요/)).toBeInTheDocument()
    expect(within(banner).getByRole('button', { name: '조치' })).toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
  })

  test('닫힌 이슈(완료)면 배너에 안내만 남고 「조치」 단추가 없다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({ id: 100, status: 'DONE' }), handlers: wfHandlers })
    const banner = await screen.findByTestId('issue-workflow-suspended-banner')
    expect(within(banner).getByTestId('issue-workflow-suspended-guide')).toBeInTheDocument()
    expect(within(banner).queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  test('워크플로우 수정 권한이 없으면 배너에 안내만 남는다', async () => {
    await openIssueDetail({ key: KEY, detail: createIssueDetail({ summary: createIssue({ projectKey: KEY, id: 100 }), viewerCanEditWorkflow: false }), handlers: wfHandlers })
    const banner = await screen.findByTestId('issue-workflow-suspended-banner')
    expect(within(banner).getByTestId('issue-workflow-suspended-guide')).toHaveTextContent('프로젝트 관리자·담당자')
    expect(within(banner).queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })
})

describe('보고자 (WP-272·WP-944)', () => {
  test('상태·담당 그룹 담당자 아래에 읽기 전용 보고자 이름과 생성일이 보인다', async () => {
    await openIssueDetail({
      key: KEY,
      detail: detailWith({ createdAt: '2026-10-03T12:00:00Z' }, { reporter: { id: 5, username: 'kim', name: '김보고', kind: 'HUMAN' } }),
    })
    const group = screen.getByTestId('property-group-status-people')
    const reporter = within(group).getByTestId('issue-reporter')
    expect(reporter).toHaveTextContent('김보고')
    expect(within(reporter).getByTestId('issue-reporter-created')).toHaveTextContent('· 10월 3일 생성')
    // 읽기 전용 — 고르기 단추가 없다. 이름은 사람 카드 단추(WP-1767)라 단추 자체는 있다.
    expect(screen.queryByTestId('reporter-picker-trigger')).not.toBeInTheDocument()
    expect(within(reporter).getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['person-card-trigger-5'])
    // 담당자 필드 뒤(문서 순서)에 놓인다 — 실제 세로 좌표는 같은 순서의 블록 배치라 DOM 순서로 지킨다.
    const assignee = within(group).getByTestId('assignee-picker-trigger')
    expect(assignee.compareDocumentPosition(reporter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('보고자를 바꿀 수 있으면 활성 사람 구성원(AI·비활성·지금 보고자 제외)을 골라 PUT 으로 바꾼다', async () => {
    const puts: unknown[] = []
    const { user } = await openIssueDetail({
      key: KEY,
      detail: detailWith({}, { reporter: { id: 5, username: 'kim', name: '김보고', kind: 'HUMAN' }, viewerCanChangeReporter: true }),
      members: [
        createMember({ userId: 5, username: 'kim', name: '김보고', kind: 'HUMAN' }),
        createMember({ userId: 7, username: 'lee', name: '이새보고', kind: 'HUMAN' }),
        createMember({ userId: 9, username: 'bot', name: '이슈 에이전트', kind: 'AGENT' }),
        createMember({ userId: 8, username: 'off', name: '정지된분', kind: 'HUMAN', active: false }),
      ],
      handlers: [
        http.put(`${BASE}/reporter`, async ({ request }) => {
          puts.push(await request.json())
          return HttpResponse.json({ id: 7, username: 'lee', name: '이새보고', kind: 'HUMAN' })
        }),
      ],
    })
    await user.click(screen.getByTestId('reporter-picker-trigger'))
    const picker = await screen.findByTestId('reporter-picker')
    expect(within(picker).getByTestId('reporter-option-7')).toBeInTheDocument()
    expect(within(picker).queryByTestId('reporter-option-9')).not.toBeInTheDocument()
    expect(within(picker).queryByTestId('reporter-option-8')).not.toBeInTheDocument()
    expect(within(picker).queryByTestId('reporter-option-5')).not.toBeInTheDocument()
    await user.click(within(picker).getByTestId('reporter-option-7'))
    await waitFor(() => expect(puts).toEqual([{ userId: 7 }]))
    expect(await screen.findByText('보고자를 바꿨습니다')).toBeInTheDocument()
    // 다른 사람이 바꿀 때는 넘기기 확인창이 없다.
    expect(screen.queryByTestId('reporter-handover-confirm')).not.toBeInTheDocument()
  })

  test('지금 보고자가 스스로 넘기면 확인창을 거친다 — 취소하면 바꾸지 않는다', async () => {
    const puts: unknown[] = []
    const { user } = await openIssueDetail({
      key: KEY,
      // 로그인 사용자(id 1)가 보고자다.
      detail: detailWith({}, { reporter: { id: 1, username: 'testuser', name: '테스트', kind: 'HUMAN' }, viewerCanChangeReporter: true }),
      members: [
        createMember({ userId: 1, username: 'testuser', name: '테스트', kind: 'HUMAN' }),
        createMember({ userId: 7, username: 'lee', name: '이새보고', kind: 'HUMAN' }),
      ],
      handlers: [
        http.put(`${BASE}/reporter`, async ({ request }) => {
          puts.push(await request.json())
          return HttpResponse.json({ id: 7, username: 'lee', name: '이새보고', kind: 'HUMAN' })
        }),
      ],
    })
    await user.click(screen.getByTestId('reporter-picker-trigger'))
    await user.click(await screen.findByTestId('reporter-option-7'))
    const confirm = await screen.findByTestId('reporter-handover-confirm')
    expect(confirm).toHaveTextContent('보고자를 이새보고님에게 넘길까요?')
    await user.click(within(confirm).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('reporter-handover-confirm')).not.toBeInTheDocument())
    expect(puts).toEqual([])

    await user.click(screen.getByTestId('reporter-picker-trigger'))
    await user.click(await screen.findByTestId('reporter-option-7'))
    await user.click(await screen.findByTestId('reporter-handover-confirm-ok'))
    await waitFor(() => expect(puts).toEqual([{ userId: 7 }]))
  })

  test('AI(AGENT)가 만든 이슈는 보고자 아바타에 에이전트 표식이 붙는다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({}, { reporter: { id: 9, username: 'issue-agent', name: '이슈 에이전트', kind: 'AGENT' } }) })
    const reporter = screen.getByTestId('issue-reporter')
    expect(reporter).toHaveTextContent('이슈 에이전트')
    expect(within(reporter).getByLabelText('이슈 에이전트 (에이전트)')).toBeInTheDocument()
  })

  test('보고자 정보를 찾지 못하면 「알 수 없음」으로 표시한다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({}, { reporter: null }) })
    expect(screen.getByTestId('issue-reporter')).toHaveTextContent('알 수 없음')
  })

  // 롤링 배포 중 구 API 응답 — reporter 키 자체가 없으면 「알 수 없음」으로 오해하게 하지 않는다.
  test('구버전 서버라 reporter 필드가 없으면 보고자 행을 숨긴다', async () => {
    const detail = detailWith()
    delete detail.reporter
    await openIssueDetail({ key: KEY, detail })
    expect(screen.getByTestId('issue-status-select')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-reporter')).not.toBeInTheDocument()
    expect(screen.getByTestId('property-group-status-people')).not.toHaveTextContent('보고자')
  })
})

describe('첨부 스트립 (#343·#798)', () => {
  // 채팅 컴포저(useAttachmentDraft)와 첨부 스트립이 함께 마운트돼도 공용 useDriveSpaces 로 한 번만 조회한다.
  test('드라이브 스페이스 조회가 중복 호출되지 않는다 (#798)', async () => {
    const requests = recordRequests()
    const { user } = await openIssueDetail({ key: KEY, detail: detailWith({ attachmentCount: 0 }) })
    expect(await screen.findByTestId('issue-attachment-strip')).toBeInTheDocument()
    // 채팅 컴포저는 드로워 안에서 늦게 마운트된다 — 연 뒤에 그 중복 호출을 본다.
    await user.click(screen.getByTestId('issue-chat-open'))
    expect(await screen.findByTestId('chat-composer-input')).toBeInTheDocument()
    await waitFor(() => expect(requests.count('GET', '/api/v1/drive/spaces')).toBe(1))
    // 늦게 붙는 중복 호출이 없는지 잠시 더 본다(부재 확인 — 컴포저 마운트 직후 효과까지 흘려보낸다).
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(requests.count('GET', '/api/v1/drive/spaces')).toBe(1)
  })

  test('첨부는 본문 아래 스트립으로 보이고 속성 레일엔 없다', async () => {
    await openIssueDetail({
      key: KEY,
      detail: detailWith({ attachmentCount: 2 }),
      attachments: [
        createAttachment({ fileId: 1, originalName: 'spec.pdf', mimeType: 'application/pdf', sizeBytes: 1234, attachedById: 9 }),
        createAttachment({ fileId: 2, originalName: 'shot.png', mimeType: 'image/png', sizeBytes: 5678, attachedById: 9 }),
      ],
    })
    const strip = screen.getByTestId('issue-attachment-strip')
    expect(await within(strip).findByText('spec.pdf')).toBeInTheDocument()
    expect(within(screen.getByTestId('property-rail')).queryByText('첨부')).not.toBeInTheDocument()
  })

  test('첨부가 0개인 스트립은 「첨부가 없습니다」 대신 드롭존만 보인다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith({ attachmentCount: 0 }) })
    const strip = screen.getByTestId('issue-attachment-strip')
    const dropzone = await within(strip).findByTestId('attachment-dropzone')
    expect(dropzone).toHaveTextContent('파일을 드롭하거나 클릭해 첨부')
    expect(within(strip).queryByText('첨부가 없습니다')).not.toBeInTheDocument()
  })
})

describe('헤더·본문', () => {
  // 이슈 상세 → 목록 복귀 경로 부재 회귀 방지.
  test('브레드크럼 프로젝트 링크 클릭 → 이슈 목록 고정 주소로 이동(WP-2085)', async () => {
    const { user, location } = await openIssueDetail({ key: KEY, detail: detailWith() })
    const nav = screen.getByRole('navigation', { name: '이슈 경로' })
    await user.click(within(nav).getByRole('link', { name: 'Workplace' }))
    // 이동은 전환(transition)으로 일어나 프로젝트 화면 모듈을 처음 불러오는 동안 주소가 그대로다 — 첫 화면 대기만큼 기다린다.
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`), { timeout: PAGE_LOAD_TIMEOUT })
  })

  // Tailwind `container` 는 브레이크포인트별 max-width 를 강제한다 — 본문 조상 어디에도 없어야 전체폭을 쓴다.
  test('본문 컨테이너는 중앙정렬 max-width(container) 없이 전체폭을 쓴다', async () => {
    await openIssueDetail({ key: KEY, detail: detailWith() })
    let node = screen.getByTestId('issue-title-heading').parentElement
    while (node) {
      expect(node.classList.contains('container')).toBe(false)
      node = node.parentElement
    }
  })

  // 켜짐 조건·리스너 등록은 issueDraft.test.ts·useUnsavedChangesWarning.test.tsx — 여기선 본문 편집 → 경고 → 취소 → 해제 배선.
  test('본문 편집 중엔 beforeunload 경고가 켜지고, 취소하면 해제된다 (#823)', async () => {
    const dispatchBeforeUnload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const { user } = await openIssueDetail({ key: KEY, detail: detailWith() })
    await user.click(screen.getByRole('button', { name: '본문 편집' }))
    setRichBody(await screen.findByTestId('issue-body-textarea'), '취소될 변경사항')
    await waitFor(() => expect(dispatchBeforeUnload()).toBe(true))
    await user.click(screen.getByTestId('issue-body-cancel'))
    await waitFor(() => expect(dispatchBeforeUnload()).toBe(false))
  })
})
