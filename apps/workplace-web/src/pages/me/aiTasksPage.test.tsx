// AI 위임 작업(WP-377) 데스크톱 — 화면 테스트(WP-971, WP-995).
// 서버 순서 그대로의 행·AI 진행 배지·최근 보고·진행률·에이전트 유형·마지막 보고, 범위·빠른 필터 칩 → URL·요청 파라미터,
// 칩 건수(counts), 완료 칩 배지 톤, 빈 상태·조건 빈 상태·필터 지우기, 첫 페이지 실패·다시 시도, 에픽·프로젝트 묶음,
// 다음 회차 대기 툴팁·경고는 API 응답이 화면 문구·순서·주소로 바뀌는 것이라 브라우저 없이 판정되므로
// e2e/pages/me/ai-tasks.spec.ts 에서 옮겼다. 폭에 따른 접기·헤더 정렬·표 넘침(@layout)·다시 시도 초점(@input)·
// 대표 행 구조(@wiring)는 E2E 에 남는다.
// 페이지 컴포넌트(AiDelegatedTasksPage)를 renderScreen 으로 띄운다 — 앱 셸·라우트가 필요 없다(빈 상태 「AI 배정하기」 이동은 location() 으로 본다).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { OFFLINE_NO_SINCE_TOOLTIP, STALE_TOOLTIP } from '@/lib/agentWork'
import { stubFirstVisitSentinel } from '@/test/firstVisitSentinel'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { IssueResponse } from '@/types/issue'
import type { UserSummary } from '@/types/user'

import {
  agentWorker as agent,
  createAgentWork,
  createAiTaskCounts,
  createScheduledIssue,
  KST_1430,
  minutesAgo,
} from '../../../e2e/factories/agentWork.factory'
import { createAiAgentsResponse, createAiAgentStatus, createAiAgentWork } from '../../../e2e/factories/aiAgent.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'
import { familyRows } from '../../../e2e/fixtures/ai-tasks-family'
import { GROUPED_ROWS } from '../../../e2e/fixtures/ai-tasks-groups'
import { projectRows } from '../../../e2e/fixtures/ai-tasks-projects'
import AiDelegatedTasksPage from './AiDelegatedTasksPage'
import { AiTasksMobileList } from './aiTasks/AiTasksMobileList'
import { AiTasksTable } from './aiTasks/AiTasksTable'

const human: UserSummary = { id: 1, username: 'kim', name: '김사람', kind: 'HUMAN' }
const LIST = '/api/v1/me/ai-tasks'
const COUNTS = '/api/v1/me/ai-tasks/counts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// 서버가 급한 순으로 준 행 — 화면은 이 순서를 그대로 그린다(클라이언트 재정렬 금지). E2E 와 같은 데이터.
const ROWS: IssueResponse[] = [
  createIssue({
    id: 412, number: 412, title: '로그인 실패 시 재시도 제한', status: 'IN_PROGRESS', priority: 'HIGH', assignees: [agent, human],
    agentWork: [
      createAgentWork({ worker: agent, state: 'INPUT_REQUIRED', note: '잠금 시간을 5분/30분 중 어느 쪽으로 할까요?', updatedAt: minutesAgo(90) }),
      createAgentWork({ worker: human, state: 'WORKING', updatedAt: minutesAgo(10) }),
    ],
  }),
  createIssue({
    id: 416, number: 416, title: 'GitHub 연동 권한 확인', status: 'IN_PROGRESS', assignees: [agent],
    agentWork: [createAgentWork({ state: 'AUTH_REQUIRED', note: 'GitHub 토큰 권한이 필요해요', updatedAt: minutesAgo(40) })],
  }),
  createIssue({
    id: 415, number: 415, title: '이슈 목록 CSV 내보내기', status: 'IN_PROGRESS', assignees: [agent],
    agentWork: [createAgentWork({ state: 'REVIEW', note: 'PR #512 올렸어요 — 리뷰 부탁드려요', progress: 100 })],
  }),
  createIssue({
    id: 377, number: 377, title: 'AI 도구 작업 기록 표시', status: 'IN_PROGRESS', assignees: [human],
    agentWork: [createAgentWork({ worker: human, state: 'WORKING', note: 'MCP 헤더 처리 중', stepsDone: 3, stepsTotal: 5 })],
  }),
  createIssue({
    id: 380, number: 380, title: '알림 설정 화면 다크모드 대비', status: 'IN_PROGRESS', assignees: [human],
    agentWork: [createAgentWork({ worker: human, state: 'WORKING', updatedAt: minutesAgo(190), stale: true })],
  }),
  createIssue({
    id: 420, number: 420, title: '검색 인덱스 재생성', status: 'TODO', assignees: [agent],
    agentWork: [createAgentWork({ state: 'SUBMITTED', tool: null, note: '개발 → PR 리뷰·머지', updatedAt: minutesAgo(15) })],
  }),
  createIssue({ id: 418, number: 418, title: '위키 내보내기 PDF 여백', status: 'TODO', assignees: [agent] }),
]

/** 목록·건수 응답 + 두 요청의 검색 파라미터 기록. list 는 함수로 주면 요청마다 고른다. */
function aiHandlers(
  list: IssueResponse[] | ((sp: URLSearchParams) => Response | Promise<Response>) = ROWS,
  counts = createAiTaskCounts({ all: 6, actionRequired: 4, inputRequired: 7, review: 1, blocked: 3, working: 2 }),
) {
  const seen = { list: [] as URLSearchParams[], counts: [] as URLSearchParams[] }
  const handlers = [
    http.get(LIST, ({ request }) => {
      const sp = new URL(request.url).searchParams
      seen.list.push(sp)
      return typeof list === 'function' ? list(sp) : HttpResponse.json(createIssueSearchResponse(list))
    }),
    http.get(COUNTS, ({ request }) => {
      seen.counts.push(new URL(request.url).searchParams)
      return HttpResponse.json(counts)
    }),
  ]
  return { seen, handlers }
}

function renderAiTasks(path = '/me/ai-tasks', ...args: Parameters<typeof aiHandlers>) {
  const { seen, handlers } = aiHandlers(...args)
  return { ...renderScreen(<AiDelegatedTasksPage />, { path, handlers }), seen }
}

/** 표 안 행 testid 순서(ai-row-N / ai-epic-N 만). */
function rowOrder(root: HTMLElement = document.body, pattern = /^ai-row-\d+$/) {
  return [...root.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')!).filter((t) => pattern.test(t))
}

describe('AI 위임 작업 표', () => {
  // 서버 순서·상태 배지·최근 보고 title·진행률·도구·마지막 보고·담당자 아바타(+1)·제목 링크·답변 필요 칩 링크가 응답 그대로 그려지는지 지킨다.
  test('행에 AI 진행·최근 보고·진행률·담당자·에이전트 유형·마지막 보고를 서버 순서대로 보인다', async () => {
    renderAiTasks()
    await screen.findByTestId('ai-row-418')
    expect(rowOrder()).toEqual(['ai-row-412', 'ai-row-416', 'ai-row-415', 'ai-row-377', 'ai-row-380', 'ai-row-420', 'ai-row-418'])

    expect(screen.getByTestId('ai-row-412-state')).toHaveTextContent('답변 필요')
    expect(screen.getByTestId('ai-row-416-state')).toHaveTextContent('인증 필요')
    expect(screen.getByTestId('ai-row-415-state')).toHaveTextContent('검토 필요')
    expect(screen.getByTestId('ai-row-377-state')).toHaveTextContent('작업 중')
    expect(screen.getByTestId('ai-row-418-state')).toHaveTextContent('시작 전')
    expect(screen.getByTestId('ai-row-420-state')).toHaveTextContent(/^작업 예정$/)

    // 최근 보고 — 전체 문구는 title. 보고가 없으면 —.
    const note = screen.getByTestId('ai-row-412-note')
    expect(note).toHaveTextContent(/^잠금 시간을 5분\/30분 중 어느 쪽으로 할까요\?$/)
    expect(note).toHaveAttribute('title', '잠금 시간을 5분/30분 중 어느 쪽으로 할까요?')
    expect(screen.getByTestId('ai-row-380-note')).toHaveTextContent(/^—$/)
    // 작업 예정(SUBMITTED) 행의 note — 워크플로우가 넘긴 경로(어디서 넘어왔는지)가 그대로 보인다(WP-2711).
    expect(screen.getByTestId('ai-row-420-note')).toHaveTextContent(/^개발 → PR 리뷰·머지$/)

    // 진행률 — 단계 3/5, progress 만 있으면 퍼센트, 없으면 —.
    expect(screen.getByTestId('ai-row-377-progress')).toHaveTextContent('3/5')
    expect(screen.getByTestId('ai-row-415-progress')).toHaveTextContent('100%')
    expect(screen.getByTestId('ai-row-412-progress')).toHaveTextContent(/^—$/)

    // 에이전트 유형 — claude-code → Claude Code, 작업 없는 행·도구 null 행은 —(9번째 칸), null 글자 없음.
    expect(screen.getByTestId('ai-row-412-tool')).toHaveTextContent(/^Claude Code$/)
    expect(screen.queryByTestId('ai-row-418-tool')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-row-420-tool')).not.toBeInTheDocument()
    const startRow = screen.getByTestId('ai-row-420')
    const startCells = startRow.querySelectorAll('td')
    expect(startCells[8]).toHaveTextContent(/^—$/)
    expect(startRow).not.toHaveTextContent('null')
    // 작업 예정은 마지막 보고도 —(10번째 칸).
    expect(screen.queryByTestId('ai-row-420-last')).not.toBeInTheDocument()
    expect(startCells[9]).toHaveTextContent(/^—$/)

    // 마지막 보고 — 90분 전 → 1시간 전, 무소식 툴팁은 아니다.
    expect(screen.getByTestId('ai-row-412-last')).toHaveTextContent(/^1시간 전$/)
    expect(screen.getByTestId('ai-row-412-last')).not.toHaveAttribute('title', STALE_TOOLTIP)

    // 담당자 — 대표 작업 작업자(AI 표식) + 진행 중 작업 2건이면 +1. 시작 전 행은 첫 AI 담당자.
    const row = screen.getByTestId('ai-row-412')
    expect(within(row).getByTestId(`user-avatar-${agent.id}`)).toBeInTheDocument()
    expect(within(row).getByTestId(`user-avatar-${agent.id}-agent-marker`)).toBeInTheDocument()
    expect(within(row).queryByTestId(`user-avatar-${human.id}`)).not.toBeInTheDocument()
    expect(row).toHaveTextContent('+1')
    expect(within(screen.getByTestId('ai-row-418')).getByTestId(`user-avatar-${agent.id}`)).toBeInTheDocument()

    // 제목은 이슈 상세 링크, 답변 필요 칩만 이슈 챗 링크.
    expect(within(row).getByRole('link', { name: '로그인 실패 시 재시도 제한' })).toHaveAttribute('href', '/projects/WP/issues/412')
    expect(screen.getByTestId('ai-row-412-state')).toHaveAttribute('href', '/projects/WP/issues/412?chat=1')
    expect(screen.getByTestId('ai-row-416-state')).not.toHaveAttribute('href')
    expect(screen.getByTestId('ai-row-415-state')).not.toHaveAttribute('href')
    // 좁은 폭에서 담당자 툴팁이 유형을 대신 알린다(숨김 여부는 @layout E2E) — 도구를 모르는 행은 이름만.
    expect(screen.getByTestId('ai-row-412-assignee')).toHaveAttribute('title', `${agent.name} (에이전트) · Claude Code`)
    expect(screen.getByTestId('ai-row-420-assignee')).toHaveAttribute('title', `${agent.name} (에이전트)`)
  })

  // 무소식(stale) 작업은 마지막 보고에 경고 아이콘과 툴팁을 단다.
  test('무소식 행은 마지막 보고에 경고 아이콘과 툴팁', async () => {
    renderAiTasks()
    const last = await screen.findByTestId('ai-row-380-last')
    expect(last).toHaveTextContent(/^3시간 전$/)
    expect(last).toHaveAttribute('title', STALE_TOOLTIP)
    expect(last.querySelector('svg')).not.toBeNull()
  })

  // 범위·빠른 필터 칩이 URL 과 목록 요청(scope·agentState)에 실리고, 건수 요청엔 빠른 필터가 실리지 않는다. 칩 건수는 counts 값.
  test('전체 범위·빠른 필터 칩이 URL 과 요청에 반영되고, 칩 건수는 counts 값', async () => {
    const { user, location, seen } = renderAiTasks()
    await screen.findByTestId('ai-row-412')
    expect(screen.getByTestId('ai-quick-count-all')).toHaveTextContent(/^6$/)
    expect(screen.getByTestId('ai-quick-count-inputRequired')).toHaveTextContent(/^7$/)
    // 조치 필요(WP-2362) — 칩이 맨 앞(미완료 바로 다음)이고 건수는 counts.actionRequired.
    expect(screen.getByTestId('ai-quick-actionRequired')).toHaveTextContent('조치 필요')
    expect(screen.getByTestId('ai-quick-count-actionRequired')).toHaveTextContent(/^4$/)
    expect(screen.getByTestId('ai-quick-count-review')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-quick-count-blocked')).toHaveTextContent(/^3$/)
    expect(screen.getByTestId('ai-quick-count-working')).toHaveTextContent(/^2$/)
    expect(screen.getByTestId('ai-quick-inputRequired')).toHaveTextContent('답변 필요')
    expect(screen.getByTestId('ai-quick-all')).toHaveTextContent('미완료')

    await user.click(screen.getByTestId('ai-scope-all'))
    await waitFor(() => expect(location()).toMatch(/[?&]scope=all/))
    expect(screen.getByTestId('ai-scope-all')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(seen.list.at(-1)?.get('scope')).toBe('ALL'))
    await waitFor(() => expect(seen.counts.at(-1)?.get('scope')).toBe('ALL'))

    await user.click(screen.getByTestId('ai-quick-inputRequired'))
    await waitFor(() => expect(location()).toMatch(/[?&]state=INPUT_REQUIRED/))
    expect(screen.getByTestId('ai-quick-inputRequired')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('ai-quick-all')).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(seen.list.at(-1)?.get('agentState')).toBe('INPUT_REQUIRED'))
    expect(seen.list.at(-1)?.get('scope')).toBe('ALL')
    expect(seen.counts.every((sp) => !sp.has('agentState'))).toBe(true)

    // 미완료 칩 → state 제거, 나와 관련 → scope 제거.
    await user.click(screen.getByTestId('ai-quick-all'))
    await waitFor(() => expect(screen.getByTestId('ai-quick-all')).toHaveAttribute('aria-pressed', 'true'))
    expect(new URL(location(), 'http://x').searchParams.has('state')).toBe(false)
    await user.click(screen.getByTestId('ai-scope-mine'))
    await waitFor(() => expect(screen.getByTestId('ai-scope-mine')).toHaveAttribute('aria-pressed', 'true'))
    expect(new URL(location(), 'http://x').searchParams.has('scope')).toBe(false)
  })

  // WP-396: 완료 칩 — 칩 순서, 종료 상태 넷을 쉼표 목록으로 요청, 결과별 배지 톤, 시간 칸은 종료 시각(endedAt 없으면 마지막 보고 툴팁).
  test('완료 칩은 종료 상태로 요청하고 done 건수, 행 배지는 결과별 톤', async () => {
    const DONE_ROWS: IssueResponse[] = [
      createIssue({
        id: 501, number: 501, title: '결제 웹훅 재시도 정책 정리', status: 'DONE', assignees: [agent],
        agentWork: [createAgentWork({ state: 'COMPLETED', note: 'PR #530 병합 완료', progress: 100, updatedAt: minutesAgo(3 * 24 * 60), endedAt: minutesAgo(20) })],
      }),
      createIssue({
        id: 502, number: 502, title: '대용량 첨부 미리보기 생성 실패 원인 조사', status: 'IN_PROGRESS', assignees: [agent],
        agentWork: [createAgentWork({ state: 'FAILED', note: '샌드박스 메모리 한도 초과로 중단', updatedAt: minutesAgo(90), endedAt: minutesAgo(90) })],
      }),
      createIssue({
        id: 503, number: 503, title: '구 알림 설정 마이그레이션', status: 'CANCELED', assignees: [agent],
        agentWork: [createAgentWork({ state: 'CANCELED', updatedAt: minutesAgo(200), endedAt: minutesAgo(200) })],
      }),
      createIssue({
        id: 505, number: 505, title: '재시작된 작업', status: 'IN_PROGRESS', assignees: [agent],
        agentWork: [createAgentWork({ state: 'WORKING', updatedAt: minutesAgo(5) })],
      }),
      createIssue({
        id: 504, number: 504, title: '외부 저장소 권한 없는 작업', status: 'TODO', assignees: [human],
        agentWork: [createAgentWork({ worker: human, state: 'REJECTED', note: '권한 밖 저장소라 맡지 않아요', updatedAt: minutesAgo(300), endedAt: minutesAgo(300) })],
      }),
    ]
    const { user, location, seen } = renderAiTasks('/me/ai-tasks', DONE_ROWS, createAiTaskCounts({ all: 6, done: 4 }))
    await screen.findByTestId('ai-row-501')
    const chipIds = [...screen.getByTestId('ai-quick-chips').querySelectorAll('button')].map((e) => e.getAttribute('data-testid'))
    expect(chipIds).toEqual(['ai-quick-all', 'ai-quick-actionRequired', 'ai-quick-inputRequired', 'ai-quick-review', 'ai-quick-blocked', 'ai-quick-working', 'ai-quick-waiting', 'ai-quick-scheduled', 'ai-quick-done'])
    expect(screen.getByTestId('ai-quick-scheduled')).toHaveTextContent('다음 회차 대기')
    expect(screen.getByTestId('ai-quick-done')).toHaveTextContent('완료')
    expect(screen.getByTestId('ai-quick-count-done')).toHaveTextContent(/^4$/)

    await user.click(screen.getByTestId('ai-quick-done'))
    await waitFor(() => expect(location()).toMatch(/[?&]state=DONE/))
    expect(screen.getByTestId('ai-quick-done')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('ai-quick-all')).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(seen.list.at(-1)?.get('agentState')).toBe('COMPLETED,FAILED,CANCELED,REJECTED'))
    expect(seen.counts.every((sp) => !sp.has('agentState'))).toBe(true)

    // 결과별 배지 — 완료 success·실패 옅은 위험 tint(진한 채움 아님)·취소·반려 중립 윤곽.
    await waitFor(() => expect(screen.getByTestId('ai-tasks-table').querySelector('th:last-child')).toHaveTextContent(/^종료$/))
    expect(screen.getByTestId('ai-row-501-state')).toHaveTextContent(/^완료$/)
    expect(screen.getByTestId('ai-row-501-state')).toHaveAttribute('data-variant', 'success')
    expect(screen.getByTestId('ai-row-502-state')).toHaveTextContent(/^실패$/)
    expect(screen.getByTestId('ai-row-502-state')).toHaveClass('bg-destructive/10')
    expect(screen.getByTestId('ai-row-502-state')).not.toHaveAttribute('data-variant', 'destructive')
    expect(screen.getByTestId('ai-row-503-state')).toHaveTextContent(/^취소$/)
    expect(screen.getByTestId('ai-row-503-state')).toHaveAttribute('data-variant', 'outline')
    expect(screen.getByTestId('ai-row-504-state')).toHaveTextContent(/^반려$/)
    expect(screen.getByTestId('ai-row-504-state')).toHaveAttribute('data-variant', 'outline')

    // 시간 칸은 종료 시각(3일 전 보고가 아니라 20분 전 종료), endedAt 없는 행은 마지막 보고임을 툴팁으로 밝힌다.
    expect(screen.getByTestId('ai-row-501-last')).toHaveTextContent(/^20분 전$/)
    expect(screen.getByTestId('ai-row-501-last')).toHaveAttribute('title', '종료 20분 전')
    expect(screen.getByTestId('ai-row-505-last')).toHaveAttribute('title', '마지막 보고 5분 전')
  })

  // WP-450: 다음 회차 대기 칩 → agentState=SCHEDULED, 예정 시각은 배지 툴팁(WP-3422) — 넓은·좁은 배지 둘 다. 기준 시각 고정.
  test('다음 회차 대기 칩은 SCHEDULED 로 요청하고, 예정 시각은 최근 보고 칸이 아니라 배지 툴팁에 있다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(KST_1430))
    const rows = [
      createScheduledIssue(601, '주간 리포트 생성', { note: '다른 작업에 양보했어요' }),
      createScheduledIssue(602, '로그 정리', { note: '예정 없이 양보', nextRunAt: null }),
    ]
    const { user, location, seen } = renderAiTasks('/me/ai-tasks', rows, createAiTaskCounts({ all: 5, scheduled: 2 }))
    await screen.findByTestId('ai-row-601')
    expect(screen.getByTestId('ai-quick-count-scheduled')).toHaveTextContent(/^2$/)

    await user.click(screen.getByTestId('ai-quick-scheduled'))
    await waitFor(() => expect(location()).toMatch(/[?&]state=SCHEDULED/))
    expect(screen.getByTestId('ai-quick-scheduled')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(seen.list.at(-1)?.get('agentState')).toBe('SCHEDULED'))

    expect(screen.getByTestId('ai-row-601-state')).toHaveTextContent(/^다음 회차 대기$/)
    for (const [id, tip] of [
      [601, '내일 09:00 이후 (예정 2026-10-19 09:00)'],
      [602, '다른 작업 뒤 이어서'],
    ] as const) {
      expect(screen.getByTestId(`ai-row-${id}-state`)).toHaveAttribute('title', tip)
      expect(screen.getByTestId(`ai-row-${id}-state-compact`)).toHaveAttribute('title', tip)
      expect(screen.queryByTestId(`ai-row-${id}-next-run`)).not.toBeInTheDocument()
      expect(screen.queryByTestId(`ai-row-${id}-overdue`)).not.toBeInTheDocument()
    }
    const note = screen.getByTestId('ai-row-601-note')
    expect(note).toHaveTextContent(/^다른 작업에 양보했어요$/)
    // 예정 라벨이 빠져 보고 글이 그 줄의 첫 요소다.
    expect(note.parentElement!.firstElementChild).toBe(note)
  })

  // WP-3422: 예정이 2시간 넘게 지난 행은 최근 보고 앞에 경고 아이콘만 — 까닭은 아이콘 이름·툴팁, 「곧 시작」 글은 없다.
  test('예정이 2시간 넘게 지난 행은 최근 보고 앞에 경고 아이콘만', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(KST_1430))
    const past = { nextRunAt: '2026-10-18T01:00:00Z', overdue: true }
    const rows = [
      createScheduledIssue(611, '지난 회차', { ...past, note: '아직 못 시작했어요' }),
      createScheduledIssue(612, '지난 회차 보고 없음', { ...past, note: null }),
      createScheduledIssue(613, '보고 없음', { note: null }),
    ]
    renderAiTasks('/me/ai-tasks', rows, createAiTaskCounts({ all: 3, scheduled: 3 }))
    const row = await screen.findByTestId('ai-row-611')
    const mark = within(row).getByRole('img', { name: '예정 시각이 2시간 넘게 지났습니다' })
    expect(mark).toBe(screen.getByTestId('ai-row-611-overdue'))
    expect(mark.compareDocumentPosition(screen.getByTestId('ai-row-611-note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(row).queryByText('곧 시작')).not.toBeInTheDocument()
    // 배지 툴팁도 경고와 어긋나는 「곧 시작」 없이 예정 시각만.
    expect(screen.getByTestId('ai-row-611-state')).toHaveAttribute('title', '예정 2026-10-18 10:00')
    expect(screen.getByTestId('ai-row-612-overdue')).toBeInTheDocument()
    expect(screen.getByTestId('ai-row-612-note')).toHaveTextContent(/^—$/)
    expect(screen.getByTestId('ai-row-613-note')).toHaveTextContent(/^—$/)
    expect(screen.queryByTestId('ai-row-613-overdue')).not.toBeInTheDocument()
  })

  // WP-3422: 조치 필요 배지에는 대표 작업의 예정 툴팁을 붙이지 않는다. overdue 경고는 작업 기록의 것이라 남는다.
  test('조치 필요 행은 대표 작업이 다음 회차 대기여도 배지에 예정 툴팁이 없다', async () => {
    const rows = [
      {
        ...createScheduledIssue(621, '멈춘 실행', { overdue: true }),
        workflowSuspended: { nodeKey: 'n1', nodeName: '검토', suspendReason: null, suspendedAt: minutesAgo(30) },
      },
    ]
    renderAiTasks('/me/ai-tasks', rows, createAiTaskCounts({ all: 1, scheduled: 1 }))
    const badge = await screen.findByTestId('ai-row-621-state')
    expect(badge).toHaveTextContent(/^조치 필요$/)
    expect(badge).not.toHaveAttribute('title')
    expect(screen.getByTestId('ai-row-621-state-compact')).not.toHaveAttribute('title')
    expect(screen.getByTestId('ai-row-621-overdue')).toBeInTheDocument()
  })

  // WP-989: 반복 작업 행은 최근 보고 칸에 「↻ 매주 월·수 08:30」, 꺼진 반복은 「· 꺼짐」, 반복 없는 행엔 표식이 없다.
  test('반복 작업 행은 최근 보고 칸에 반복 표식(요약)을 보인다', async () => {
    const rows = [
      { ...createScheduledIssue(701, '아침 브리핑'), recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', time: '08:30', enabled: true } },
      { ...createScheduledIssue(702, '월간 정산'), recurrence: { rrule: 'FREQ=MONTHLY;BYMONTHDAY=15', time: '07:00', enabled: false } },
      createScheduledIssue(703, '한 번만'),
    ]
    renderAiTasks('/me/ai-tasks', rows, createAiTaskCounts({ all: 3, scheduled: 3 }))
    const marker = await screen.findByTestId('ai-row-701-recurrence')
    expect(marker).toHaveTextContent(/^매주 월·수 08:30$/)
    expect(marker).toHaveAttribute('title', '반복 매주 월·수 08:30')
    // 예정 라벨은 없고(WP-3422), 반복 표식이 있고 보고 글이 없으면 「—」도 그리지 않는다.
    expect(screen.queryByTestId('ai-row-701-next-run')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-row-701-note')).not.toBeInTheDocument()
    expect(screen.getByTestId('ai-row-702-recurrence')).toHaveTextContent(/^매월 15일 07:00 · 꺼짐$/)
    expect(screen.queryByTestId('ai-row-703-recurrence')).not.toBeInTheDocument()
  })

  // WP-2291: 「직접 실행」 맡기기는 되풀이가 아니라 반복 아이콘 없이 「직접 실행」만 보인다.
  test('직접 실행 행은 반복 아이콘 없이 「직접 실행」 표식을 보인다', async () => {
    const rows = [{ ...createScheduledIssue(704, '보고서 정리'), recurrence: { rrule: 'FREQ=MANUAL', time: '09:00', enabled: true } }]
    renderAiTasks('/me/ai-tasks', rows, createAiTaskCounts({ all: 1, scheduled: 1 }))
    const marker = await screen.findByTestId('ai-row-704-recurrence')
    expect(marker).toHaveTextContent(/^직접 실행$/)
    expect(marker).toHaveAttribute('title', '직접 실행')
    expect(marker.querySelector('svg')).toBeNull()
  })
})

// 창 렌더링(WP-3574) — 행이 많으면 화면 근처만 그린다. jsdom 은 clientHeight 가 0 이라 window.innerHeight 만큼으로 어림해 그린다.
describe('AI 위임 작업 표 창 렌더링', () => {
  /** AI 작업이 걸린 행 n 개 — 번호 1..n, 서버 순서 그대로. */
  const manyIssues = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      createIssue({
        id: i + 1, number: i + 1, title: `이슈 ${i + 1}`, assignees: [agent],
        agentWork: [createAgentWork({ state: 'WORKING', updatedAt: minutesAgo(5) })],
      }),
    )
  const table = () => within(screen.getByTestId('ai-tasks-table')).getByRole('table')
  const drawnRows = () => rowOrder().length
  const spacers = () => table().querySelectorAll('tbody tr[aria-hidden="true"]')

  test('150행이면 화면 근처 행만 그리고 전체 줄 수를 aria-rowcount 로 알린다', async () => {
    renderAiTasks('/me/ai-tasks', manyIssues(150))
    await screen.findByTestId('ai-row-1')
    expect(drawnRows()).toBeLessThan(60)
    // 머리 행 1 + 프로젝트 머리 1 + 150행.
    expect(table()).toHaveAttribute('aria-rowcount', '152')
    expect(screen.getByTestId('ai-row-1')).toHaveAttribute('aria-rowindex', '3')
    expect(spacers().length).toBeGreaterThan(0)
  })

  test('다음 쪽이 남아 있으면 aria-rowcount 는 -1 이다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    renderAiTasks('/me/ai-tasks', (sp) =>
      sp.get('cursor')
        ? HttpResponse.json(createIssueSearchResponse([], null))
        : HttpResponse.json(createIssueSearchResponse(manyIssues(150), 'p2')),
    )
    stopScrolling()
    await screen.findByTestId('ai-row-1')
    expect(table()).toHaveAttribute('aria-rowcount', '-1')
  })

  test('60행이면 모두 그리고 aria-rowcount·빈 줄이 없다', async () => {
    renderAiTasks('/me/ai-tasks', manyIssues(60))
    await screen.findByTestId('ai-row-60')
    expect(drawnRows()).toBe(60)
    expect(table()).not.toHaveAttribute('aria-rowcount')
    expect(screen.getByTestId('ai-row-1')).not.toHaveAttribute('aria-rowindex')
    expect(spacers()).toHaveLength(0)
  })

  test('다음 쪽을 받아 60행에서 160행이 돼도 첫 행 요소는 그대로다', async () => {
    const rows = manyIssues(160)
    const { rerender } = render(<MemoryRouter><AiTasksTable items={rows.slice(0, 60)} /></MemoryRouter>)
    await screen.findByTestId('ai-row-60')
    const first = screen.getByTestId('ai-row-1')

    rerender(<MemoryRouter><AiTasksTable items={rows} /></MemoryRouter>)

    await waitFor(() => expect(table()).toHaveAttribute('aria-rowcount', '162'))
    expect(screen.getByTestId('ai-row-1')).toBe(first)
  })

  test('⋯ 메뉴를 연 채 재조회로 그 행이 멀리 옮겨 가도 메뉴가 남고, Esc 뒤 초점이 ⋯ 로 돌아온다', async () => {
    let rows = manyIssues(150)
    const view = renderAiTasks('/me/ai-tasks', () => HttpResponse.json(createIssueSearchResponse(rows)))
    await screen.findByTestId('ai-row-1')
    const trigger = within(screen.getByTestId('ai-row-1')).getByRole('button')
    await view.user.click(trigger)
    const menu = await screen.findByRole('menu')

    rows = [...rows].reverse()
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['ai-tasks'] }))
    await screen.findByTestId('ai-row-150')

    expect(menu).toBeInTheDocument()
    await view.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByTestId('ai-row-1')).getByRole('button')))
    expect(document.activeElement).toBe(trigger)
  })

  // Safari 는 마우스로 누른 단추에 초점을 주지 않는다 — fireEvent.click 은 초점을 옮기지 않아 그 상황 그대로다.
  test.each([
    ['⋯ 메뉴가', false],
    ['「작업 기록 정리」 확인 창이', true],
  ])('누른 단추가 초점을 받지 않는 브라우저에서도 재조회로 그 행이 멀리 옮겨 갈 때 %s 남는다', async (_name, openDialog) => {
    let rows = manyIssues(150).map((it) => ({ ...it, agentWork: it.agentWork!.map((w) => ({ ...w, viewerCanCancel: true })) }))
    const view = renderAiTasks('/me/ai-tasks', () => HttpResponse.json(createIssueSearchResponse(rows)))
    await screen.findByTestId('ai-row-1')
    fireEvent.click(screen.getByTestId('ai-row-1-more'))
    await screen.findByRole('menu')
    if (openDialog) {
      await view.user.click(screen.getByRole('menuitem', { name: '작업 기록 정리…' }))
      await screen.findByText('작업 기록을 정리할까요?')
    }

    rows = [...rows].reverse()
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['ai-tasks'] }))
    await screen.findByTestId('ai-row-150')

    if (openDialog) expect(screen.getByText('작업 기록을 정리할까요?')).toBeInTheDocument()
    else expect(screen.getByRole('menu')).toBeInTheDocument()
  })
})

describe('AI 위임 작업 빈·실패 상태', () => {
  // 필터 없는 빈 상태(4요소 + 「AI 배정하기」) → 빠른 필터 중 빈 상태(조건 문구 + 필터 지우기, 배정 버튼 없음).
  test('비어 있으면 안내 문구, 빠른 필터 중이면 조건 문구', async () => {
    const { user } = renderAiTasks('/me/ai-tasks', [], createAiTaskCounts())
    const empty = await screen.findByTestId('ai-row-empty')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty).toHaveTextContent('AI가 진행 중인 작업이 없습니다')
    expect(empty).toHaveTextContent('AI가 작업을 시작한 이슈만 여기에 표시됩니다.')
    expect(screen.getByTestId('ai-empty-assign')).toHaveTextContent(/^내 작업에서 AI 배정하기$/)
    expect(screen.queryByTestId('ai-empty-reset')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('ai-quick-blocked'))
    await waitFor(() => expect(screen.getByTestId('ai-row-empty')).toHaveTextContent('조건에 맞는 AI 작업이 없습니다'))
    expect(screen.getByTestId('ai-row-empty')).not.toHaveTextContent('AI가 진행 중인 작업이 없습니다')
    expect(screen.getByTestId('ai-empty-reset')).toHaveTextContent('필터 지우기') // WP-2086: 라벨 통일
    expect(screen.queryByTestId('ai-empty-assign')).not.toBeInTheDocument()
  })

  // WP-942: 「내 작업에서 AI 배정하기」는 내 작업 할당 탭 주소로 보낸다(도착 화면 배선은 my-tasks 의 @wiring E2E).
  test('AI 작업이 없으면 「내 작업에서 AI 배정하기」로 내 작업(할당 탭)에 간다', async () => {
    const { user, location } = renderAiTasks('/me/ai-tasks', [], createAiTaskCounts())
    await user.click(await screen.findByTestId('ai-empty-assign'))
    await waitFor(() => expect(location()).toBe('/me/tasks/assigned'))
  })

  // facet 만 걸려도 조건 빈 상태, 필터 지우기는 빠른 필터·facet 을 지우고 범위(scope)만 남긴다.
  test('facet 만 걸려도 조건 문구 — 필터 지우기는 빠른 필터·facet 을 지우고 범위는 남긴다', async () => {
    const { user, location } = renderAiTasks('/me/ai-tasks?scope=all&state=BLOCKED&status=DONE&priority=HIGH', [], createAiTaskCounts())
    expect(await screen.findByTestId('ai-row-empty')).toHaveTextContent('조건에 맞는 AI 작업이 없습니다')
    await user.click(screen.getByTestId('ai-empty-reset'))
    await waitFor(() => expect(location()).toBe('/me/ai-tasks?scope=all'))
    await waitFor(() => expect(screen.getByTestId('ai-row-empty')).toHaveTextContent('AI가 진행 중인 작업이 없습니다'))
    expect(screen.getByTestId('ai-quick-all')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('ai-scope-all')).toHaveAttribute('aria-pressed', 'true')
  })

  // WP-3671: 누른 단추는 빈 상태와 함께 사라진다 — 초점은 body 가 아니라 빈 상태와 목록을 감싼 칸에 있어야 한다.
  test('「필터 지우기」를 키보드로 누르면 다시 나타난 목록으로 초점이 간다(WP-3671)', async () => {
    const { user, location } = renderAiTasks('/me/ai-tasks?state=BLOCKED', (sp) =>
      HttpResponse.json(createIssueSearchResponse(sp.has('agentState') ? [] : ROWS)),
    )
    ;(await screen.findByTestId('ai-empty-reset')).focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('ai-row-412')
    expect(screen.getByTestId('ai-tasks-list')).toHaveFocus()
    expect(location()).toBe('/me/ai-tasks')
  })

  test('지운 뒤에도 AI 작업이 없으면 초점은 목록 칸에 남는다', async () => {
    const { user, location } = renderAiTasks('/me/ai-tasks?state=BLOCKED', [], createAiTaskCounts())
    ;(await screen.findByTestId('ai-empty-reset')).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('ai-row-empty')).toHaveTextContent('AI가 진행 중인 작업이 없습니다'))
    expect(screen.getByTestId('ai-tasks-list')).toHaveFocus()
    expect(location()).toBe('/me/ai-tasks')
  })

  // 응답 전에 이미 초점을 옮겨 두고, 기다리는 동안 사용자가 고른 곳은 응답이 와도 그대로 둔다(WP-3671).
  test('목록을 받는 동안에도 초점을 잃지 않고, 그사이 옮긴 초점은 빼앗지 않는다', async () => {
    const held = gate()
    const { user } = renderAiTasks('/me/ai-tasks?state=BLOCKED', async (sp) => {
      if (sp.has('agentState')) return HttpResponse.json(createIssueSearchResponse([]))
      await held.promise
      return HttpResponse.json(createIssueSearchResponse(ROWS))
    })
    ;(await screen.findByTestId('ai-empty-reset')).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('ai-tasks-list')).toHaveFocus()

    act(() => screen.getByTestId('ai-quick-all').focus())
    held.release()
    await screen.findByTestId('ai-row-412')
    expect(screen.getByTestId('ai-quick-all')).toHaveFocus()
    expect(screen.getByTestId('ai-tasks-list')).not.toHaveAttribute('tabindex')
  })

  // AI 가 작업을 보고할 때마다 이 목록이 다시 조회된다 — 그동안 빈 상태를 거두면 단추에 둔 초점이 body 로 떨어진다(WP-3671).
  test.each([
    ['필터 지우기', '/me/ai-tasks?state=BLOCKED', 'ai-empty-reset'],
    ['내 작업에서 AI 배정하기', '/me/ai-tasks', 'ai-empty-assign'],
  ])('같은 조건을 다시 받는 동안에도 「%s」 단추와 초점이 남는다', async (_label, path, testId) => {
    const held = gate()
    let refetching = false
    const { seen, queryClient } = renderAiTasks(
      path,
      async () => {
        if (refetching) await held.promise
        return HttpResponse.json(createIssueSearchResponse([]))
      },
      createAiTaskCounts(),
    )
    const button = await screen.findByTestId(testId)
    button.focus()
    refetching = true
    const before = seen.list.length
    let refetch!: Promise<void>
    act(() => {
      refetch = queryClient.invalidateQueries({ queryKey: ['ai-tasks'] })
    })
    await waitFor(() => expect(seen.list.length).toBe(before + 1))
    expect(screen.getByTestId(testId)).toBe(button)
    expect(button).toHaveFocus()

    held.release()
    await act(() => refetch)
    expect(screen.getByTestId(testId)).toBe(button)
    expect(button).toHaveFocus()
  })

  // 위와 달리 아직 결과를 모르는 동안에는 빈 상태를 보이지 않는다 — 조건을 바꾼 직후(이전 조건의 0건)와 남은 쪽을 받는 중.
  test('조건을 바꿔 받는 동안에는 이전 조건의 빈 상태를 보이지 않는다', async () => {
    const held = gate()
    const { user } = renderAiTasks('/me/ai-tasks?state=BLOCKED', async (sp) => {
      if (sp.has('agentState')) return HttpResponse.json(createIssueSearchResponse([]))
      await held.promise
      return HttpResponse.json(createIssueSearchResponse(ROWS))
    })
    await screen.findByTestId('ai-row-empty')
    await user.click(screen.getByTestId('ai-quick-all'))
    await waitFor(() => expect(screen.queryByTestId('ai-row-empty')).not.toBeInTheDocument())
    held.release()
    await screen.findByTestId('ai-row-412')
    expect(screen.queryByTestId('ai-row-empty')).not.toBeInTheDocument()
  })

  test('캐시에 0건이 남은 조건으로 돌아와도 다시 받는 동안에는 옛 빈 상태를 보이지 않는다', async () => {
    const held = gate()
    let blocked: IssueResponse[] = []
    const { user, seen, queryClient } = renderAiTasks('/me/ai-tasks?state=BLOCKED', async (sp) => {
      if (!sp.has('agentState')) return HttpResponse.json(createIssueSearchResponse(ROWS))
      if (blocked.length > 0) await held.promise
      return HttpResponse.json(createIssueSearchResponse(blocked))
    })
    await screen.findByTestId('ai-row-empty')
    await user.click(screen.getByTestId('ai-quick-all'))
    await screen.findByTestId('ai-row-412')
    // 다른 조건을 보는 사이 막힌 작업이 생겼다 — 보고 있지 않은 조건의 캐시도 낡은 것이 된다.
    blocked = [ROWS[6]]
    await act(() => queryClient.invalidateQueries({ queryKey: ['ai-tasks'] }))
    const before = seen.list.length
    await user.click(screen.getByTestId('ai-quick-blocked'))
    await waitFor(() => expect(seen.list.length).toBe(before + 1))
    await waitFor(() => expect(screen.queryByTestId('ai-row-412')).not.toBeInTheDocument())
    expect(screen.queryByTestId('ai-row-empty')).not.toBeInTheDocument()
    held.release()
    expect(await screen.findByTestId('ai-row-418')).toBeInTheDocument()
  })

  test('첫 쪽이 비었어도 남은 쪽을 받는 동안에는 빈 상태를 보이지 않는다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    const held = gate()
    const { seen } = renderAiTasks('/me/ai-tasks', async (sp) => {
      if (!sp.has('cursor')) return HttpResponse.json(createIssueSearchResponse([], 'c2'))
      await held.promise
      return HttpResponse.json(createIssueSearchResponse([]))
    })
    await waitFor(() => expect(seen.list.some((sp) => sp.has('cursor'))).toBe(true))
    expect(screen.queryByTestId('ai-row-empty')).not.toBeInTheDocument()
    stopScrolling()
    held.release()
    expect(await screen.findByTestId('ai-row-empty')).toBeInTheDocument()
  })

  test('facet(status) 하나만 걸린 주소도 조건 빈 상태와 필터 지우기를 보인다', async () => {
    renderAiTasks('/me/ai-tasks?status=DONE', [], createAiTaskCounts())
    expect(await screen.findByTestId('ai-row-empty')).toHaveTextContent('조건에 맞는 AI 작업이 없습니다')
    expect(screen.getByTestId('ai-empty-reset')).toBeInTheDocument()
  })

  // 완료 칩 0건은 「완료 기록 없음」 안내(필터 지우기·배정 버튼 없음), 완료 칩 + facet 0건은 조건 문구 + 필터 지우기.
  test('완료 칩 0건은 「아직 완료된 AI 작업이 없습니다」이고 필터 지우기가 없다', async () => {
    renderAiTasks('/me/ai-tasks?state=DONE', [], createAiTaskCounts())
    const empty = await screen.findByTestId('ai-row-empty')
    expect(empty).toHaveTextContent('아직 완료된 AI 작업이 없습니다')
    expect(empty).toHaveTextContent('AI가 작업을 끝내면 여기에 최근 종료순으로 쌓입니다.')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(screen.queryByTestId('ai-empty-reset')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-empty-assign')).not.toBeInTheDocument()
  })

  test('완료 칩 + facet 0건은 조건 문구와 필터 지우기를 유지한다', async () => {
    renderAiTasks('/me/ai-tasks?state=DONE&priority=HIGH', [], createAiTaskCounts())
    expect(await screen.findByTestId('ai-row-empty')).toHaveTextContent('조건에 맞는 AI 작업이 없습니다')
    expect(screen.getByTestId('ai-empty-reset')).toBeInTheDocument()
  })

  // 첫 페이지 500 은 빈 상태가 아니라 오류 안내 + 다시 시도, 다시 시도 성공이면 행이 그려지고 안내가 사라진다.
  test('첫 페이지 실패는 빈 상태가 아니라 오류 + 다시 시도', async () => {
    let failing = true
    const { user } = renderAiTasks('/me/ai-tasks', () =>
      failing ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(createIssueSearchResponse(ROWS)),
    )
    const error = await screen.findByTestId('ai-tasks-error')
    expect(error).toHaveTextContent('AI 위임 작업을 불러오지 못했습니다')
    expect(screen.queryByTestId('ai-row-empty')).not.toBeInTheDocument()
    failing = false
    await user.click(within(error).getByRole('button', { name: '다시 시도' }))
    await screen.findByTestId('ai-row-412')
    expect(screen.queryByTestId('ai-tasks-error')).not.toBeInTheDocument()
  })
})

describe('AI 위임 작업 가족(WP-1800)', () => {
  // 하위 행은 머리 행 바로 뒤에 한 단계 더 들여쓰고(pl-10) 부모 칩이 없다. 부모가 목록에 없는 하위는 단독 행 + 부모 칩.
  test('하위 행은 머리 행 바로 다음에 더 들여쓰이고 부모 칩이 없다', async () => {
    renderAiTasks('/me/ai-tasks', familyRows())
    const head = await screen.findByTestId('ai-row-501')
    const sub = screen.getByTestId('ai-row-502')
    expect(head.nextElementSibling).toBe(sub)
    expect(sub.querySelector('.pl-10')).not.toBeNull()
    expect(head.querySelector('.pl-5')).not.toBeNull()
    expect(screen.queryByTestId('issue-row-502-parent')).not.toBeInTheDocument()
    expect(rowOrder()).toEqual(['ai-row-501', 'ai-row-502', 'ai-row-503'])
    expect(screen.getByTestId('issue-row-503-parent')).toBeInTheDocument()
    expect(screen.getByTestId('ai-row-503').querySelector('.pl-10')).toBeNull()
  })

  // 손자(부모가 머리 아닌 하위)는 같은 들여쓰기라 실제 부모를 칩으로 남긴다.
  test('손자 행은 머리 아래 들여쓰이되 실제 부모 칩을 남긴다', async () => {
    renderAiTasks('/me/ai-tasks', familyRows(false, true))
    await screen.findByTestId('ai-row-501')
    expect(rowOrder()).toEqual(['ai-row-501', 'ai-row-502', 'ai-row-504', 'ai-row-503'])
    expect(screen.getByTestId('ai-row-504').querySelector('.pl-10')).not.toBeNull()
    expect(screen.getByTestId('issue-row-504-parent')).toHaveTextContent('502')
    expect(screen.queryByTestId('issue-row-502-parent')).not.toBeInTheDocument()
  })

  // 머리의 마지막 보고는 가족 기준(30분 전), 정체가 아니면 경고 없음 / 정체면 경고.
  test('머리의 마지막 보고는 가족 값이고 stale 에 따라 경고가 붙는다', async () => {
    renderAiTasks('/me/ai-tasks', familyRows(false))
    const last = await screen.findByTestId('ai-row-501-last')
    expect(last).toHaveTextContent('30분 전')
    expect(last).not.toHaveAttribute('title', STALE_TOOLTIP)
  })

  test('가족 stale 이면 머리의 마지막 보고에 경고가 붙는다', async () => {
    renderAiTasks('/me/ai-tasks', familyRows(true))
    const last = await screen.findByTestId('ai-row-501-last')
    expect(last).toHaveTextContent('30분 전')
    expect(last).toHaveAttribute('title', STALE_TOOLTIP)
  })
})

describe('AI 위임 작업 묶음', () => {
  // WP-375: 에픽 묶음 머리(키·└ 완료/전체)·에픽 행은 머리로만·머리 줄에 에픽 자신 AI 진행·하위 행 부모 칩 숨김·에픽 행 없는 묶음 머리.
  test('에픽 묶음 머리 아래 하위 행이 오고 에픽 부모 칩은 숨는다', async () => {
    renderAiTasks('/me/ai-tasks', GROUPED_ROWS)
    const head = await screen.findByTestId('ai-epic-412')
    expect(head).toHaveTextContent('WP-412')
    expect(head).toHaveTextContent('└ 1/5')
    expect(screen.queryByTestId('ai-row-412')).not.toBeInTheDocument()
    expect(within(head).getByTestId('ai-row-412-state')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-row-413-parent')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('ai-epic-420')).queryByTestId('ai-row-420-state')).not.toBeInTheDocument()
  })

  // WP-1211: 에픽 없는 행은 「에픽 없음 · n건」 머리 줄 하나 아래에 모이고(건수는 서버 size), 머리는 에픽 묶음처럼 행 앞에 온다.
  test('에픽 없는 행은 「에픽 없음」 머리 줄 아래에 모인다', async () => {
    renderAiTasks('/me/ai-tasks', GROUPED_ROWS)
    const head = await screen.findByTestId('ai-no-epic-WP')
    expect(head).toHaveTextContent(/^에픽 없음2건$/)
    expect(screen.getByTestId('ai-no-epic-WP-count')).toHaveTextContent(/^2건$/)
    expect(rowOrder(document.body, /^ai-(row-\d+|epic-\d+|no-epic-[A-Z]+)$/)).toEqual([
      'ai-epic-412', 'ai-row-413', 'ai-row-414', 'ai-row-415', 'ai-epic-420', 'ai-row-421', 'ai-row-422', 'ai-no-epic-WP', 'ai-row-430', 'ai-row-431',
    ])
  })

  // 「에픽 없음」 묶음 안 행의 부모 칩(비에픽·다른 프로젝트 에픽 부모)은 남고 키 + 부모 제목을 보인다(폭은 @layout E2E).
  test('「에픽 없음」 묶음 안 행의 부모 칩은 남고 키를 먼저 보인다', async () => {
    renderAiTasks('/me/ai-tasks', GROUPED_ROWS)
    const parent = await screen.findByTestId('issue-row-431-parent')
    expect(parent).toHaveTextContent(/^WP-377.*AI 작업 기록/)
  })

  // 다음 페이지 하위 행은 같은 묶음 머리 아래 이어 붙고 머리는 한 번만.
  test('다음 페이지의 하위 행은 같은 머리 아래 이어 붙는다', async () => {
    // 목록 끝 sentinel 이 곧바로 보인다고 알리는 IntersectionObserver — jsdom 은 교차를 재지 않으므로 「끝에 닿음」을 흉내 낸다.
    vi.stubGlobal('IntersectionObserver', class {
      private cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
      }
      observe(el: Element) {
        queueMicrotask(() => this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    })
    const rows = GROUPED_ROWS.filter((r) => [421, 422, 430].includes(r.number)).map((r) =>
      r.aiGroup ? { ...r, aiGroup: { ...r.aiGroup, size: 2 } } : r,
    )
    renderAiTasks('/me/ai-tasks', (sp) =>
      HttpResponse.json(
        sp.get('cursor') === 'c2' ? createIssueSearchResponse([rows[1], rows[2]]) : createIssueSearchResponse([rows[0]], 'c2'),
      ),
      createAiTaskCounts(),
    )
    await screen.findByTestId('ai-row-421')
    await screen.findByTestId('ai-row-430')
    expect(screen.getAllByTestId('ai-epic-420')).toHaveLength(1)
    expect(rowOrder(document.body, /^ai-(row|epic)-\d+$/)).toEqual(['ai-epic-420', 'ai-row-421', 'ai-row-422', 'ai-row-430'])
  })

  // WP-426: 프로젝트 머리 줄 순서·이름 링크·서버 건수(aiProject.size), 구간 안에는 그 프로젝트 행만, 에픽 묶음은 구간 안에서 유지.
  test('프로젝트별 머리 줄 아래에 그 프로젝트 행이 서버 순서대로 온다', async () => {
    renderAiTasks('/me/ai-tasks', projectRows())
    await screen.findByTestId('ai-row-2061')
    expect(rowOrder(document.body, /^ai-project-[A-Z]+-head$/)).toEqual(['ai-project-WP-head', 'ai-project-HR-head', 'ai-project-MKT-head'])
    const name = screen.getByTestId('ai-project-HR-head-name')
    expect(name).toHaveTextContent(/^인사팀$/)
    expect(name).toHaveAttribute('href', '/projects/HR')
    expect(screen.getByTestId('ai-project-HR-head-count')).toHaveTextContent(/^HR · 4$/)
    expect(screen.getByTestId('ai-project-WP-head-count')).toHaveTextContent(/^WP · 5$/)
    expect(rowOrder(screen.getByTestId('ai-project-HR'))).toEqual(['ai-row-1012', 'ai-row-1015'])
    const wp = screen.getByTestId('ai-project-WP')
    expect(within(wp).getByTestId('ai-epic-412')).toBeInTheDocument()
    expect(rowOrder(wp, /^ai-(row|epic)-\d+$/)).toEqual(['ai-epic-412', 'ai-row-413', 'ai-row-414', 'ai-row-418', 'ai-row-430'])
  })
})

// ---------------------------------------------------------------- AI별 보기(WP-1201)

const AGENTS = '/api/v1/me/ai-agents'

/** 급한 순이 아닌 순서로 준 AI 들 — 화면이 대표 상태·그 상태로 있은 시간으로 다시 줄 세운다. */
const ROSTER = [
  createAiAgentStatus(13, 'AI 개발자3', { description: '개발 — WP 저장소', lastEndedAt: minutesAgo(70) }),
  createAiAgentStatus(15, 'AI 개발자5', {
    works: [
      createAiAgentWork({ projectKey: 'WD', number: 433, title: '관리 API 권한 우회', note: '원인 확인', stateChangedAt: minutesAgo(128), updatedAt: minutesAgo(2) }),
      createAiAgentWork({ projectKey: 'WD', number: 441, state: 'WAITING', stateChangedAt: minutesAgo(200) }),
      createAiAgentWork({ projectKey: 'WD', number: 440, state: 'WAITING', stateChangedAt: minutesAgo(240) }),
    ],
  }),
  createAiAgentStatus(22, 'AI 테스터2', {
    connected: false,
    disconnectedAt: minutesAgo(47),
    works: [createAiAgentWork({ projectKey: 'WD', number: 363, title: '자율 결함 탐색 9회차' })],
  }),
  createAiAgentStatus(11, 'AI 개발자1', {
    description: '개발 — WP 저장소\n두 번째 줄',
    works: [
      createAiAgentWork({ number: 1090, title: 'AI별로 보고 싶다', state: 'INPUT_REQUIRED', note: '정렬 기준을 묻습니다', stateChangedAt: minutesAgo(38), updatedAt: minutesAgo(38) }),
      createAiAgentWork({ number: 1077, title: '지시 따르기', state: 'REVIEW' }),
    ],
    hiddenWorks: 1,
    slotsUsed: 2,
  }),
]

/** body — 응답 본문을 통째로 바꾼다(옛 API 모양처럼 필드가 빠진 응답을 줄 때, WP-1775). 없으면 agents 로 만든 기본 응답. */
function renderAgents(path: string, agents = ROSTER, status = 200, body?: unknown) {
  const seen: URLSearchParams[] = []
  const { handlers: issueHandlers, seen: issueSeen } = aiHandlers()
  const handlers = [
    ...issueHandlers,
    http.get(AGENTS, ({ request }) => {
      seen.push(new URL(request.url).searchParams)
      return status === 200
        ? HttpResponse.json((body ?? createAiAgentsResponse(agents)) as object)
        : HttpResponse.json({ message: 'boom' }, { status })
    }),
  ]
  return { ...renderScreen(<AiDelegatedTasksPage />, { path, handlers }), seen, issueSeen }
}

describe('AI 위임 작업 AI별 보기', () => {
  test('뷰 전환을 키보드로 누르면 포커스가 그 버튼에 남는다(WP-2785)', async () => {
    const { user } = renderAgents('/me/ai-tasks')
    await screen.findByTestId('ai-row-412')
    const agentsBtn = screen.getByTestId('ai-view-agents')
    agentsBtn.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('ai-agent-11')
    expect(screen.getByTestId('ai-view-agents')).toBe(agentsBtn)
    expect(agentsBtn).toHaveFocus()

    const issuesBtn = screen.getByTestId('ai-view-issues')
    issuesBtn.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('ai-row-412')
    expect(screen.getByTestId('ai-view-issues')).toBe(issuesBtn)
    expect(issuesBtn).toHaveFocus()
  })

  test('보기 전환 아이콘을 누르면 URL 에 view=agents, 이슈 필터·빠른 칩은 숨고 범위 그대로 AI 현황을 부른다', async () => {
    const { user, location, seen } = renderAgents('/me/ai-tasks')
    await screen.findByTestId('ai-row-412')
    expect(screen.getByTestId('ai-view-issues')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByTestId('ai-view-agents'))

    await waitFor(() => expect(location()).toMatch(/[?&]view=agents/))
    await screen.findByTestId('ai-agent-11')
    expect(seen.at(-1)?.get('scope')).toBe('MINE')
    expect(screen.getByTestId('ai-view-agents')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('ai-quick-chips')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ai-tasks-table')).not.toBeInTheDocument()

    // 전체 범위 → scope=ALL, 이슈별로 돌아가면 view 키가 빠진다.
    await user.click(screen.getByTestId('ai-scope-all'))
    await waitFor(() => expect(seen.at(-1)?.get('scope')).toBe('ALL'))
    await user.click(screen.getByTestId('ai-view-issues'))
    await screen.findByTestId('ai-row-412')
    expect(new URL(location(), 'http://x').searchParams.has('view')).toBe(false)
  })

  test('AI 를 급한 순으로 줄 세우고 상태·그 상태로 있은 시간·지금 하는 일·맡은 일·자리를 보인다', async () => {
    const { issueSeen } = renderAgents('/me/ai-tasks?view=agents&scope=all')
    await screen.findByTestId('ai-agent-11')
    // 이슈별 목록은 부르지 않는다.
    expect(issueSeen.list).toHaveLength(0)
    expect(rowOrder(document.body, /^ai-agent-\d+$/)).toEqual(['ai-agent-11', 'ai-agent-22', 'ai-agent-15', 'ai-agent-13'])

    const dev1 = screen.getByTestId('ai-agent-11')
    expect(within(dev1).getByTestId('ai-agent-11-state')).toHaveTextContent('답변 필요')
    expect(within(dev1).getByTestId('ai-agent-11-since')).toHaveTextContent('38분째')
    expect(within(dev1).getByTestId('ai-agent-11-lead')).toHaveTextContent('WP-1090AI별로 보고 싶다')
    expect(within(dev1).getByTestId('ai-agent-11-lead')).toHaveTextContent('정렬 기준을 묻습니다')
    // 설명은 첫 줄만, 답변 필요 칩은 이슈 챗으로, 검토 필요는 칩이 아니라 건수.
    expect(dev1).toHaveTextContent('개발 — WP 저장소')
    expect(dev1).not.toHaveTextContent('두 번째 줄')
    expect(within(dev1).getByTestId('ai-agent-11-work-WP-1090')).toHaveAttribute('href', expect.stringContaining('/projects/WP/issues/1090'))
    expect(within(dev1).queryByTestId('ai-agent-11-work-WP-1077')).not.toBeInTheDocument()
    expect(within(dev1).getByTestId('ai-agent-11-reviews')).toHaveTextContent('검토 대기 1')
    expect(within(dev1).getByTestId('ai-agent-11-hidden')).toHaveTextContent('+다른 프로젝트 1')
    expect(within(dev1).getByTestId('ai-agent-11-slots')).toHaveTextContent('2/5')
    expect(within(dev1).getByTestId('ai-agent-11-live')).toHaveAttribute('data-connected', 'true')

    const tester = screen.getByTestId('ai-agent-22')
    expect(within(tester).getByTestId('ai-agent-22-state')).toHaveTextContent('연결 끊김')
    expect(within(tester).getByTestId('ai-agent-22-since')).toHaveTextContent('47분째 신호 없음')
    expect(within(tester).getByTestId('ai-agent-22-live')).toHaveAttribute('data-connected', 'false')

    // 대표 작업은 같은 묶음에서 그 상태로 오래 있은 것, 3자리면 3/5.
    expect(within(screen.getByTestId('ai-agent-15')).getByTestId('ai-agent-15-lead')).toHaveTextContent('WD-433')
    expect(within(screen.getByTestId('ai-agent-15')).getByTestId('ai-agent-15-slots')).toHaveTextContent('3/5')

    const idle = screen.getByTestId('ai-agent-13')
    expect(within(idle).getByTestId('ai-agent-13-state')).toHaveTextContent('쉬는 중')
    expect(within(idle).getByTestId('ai-agent-13-since')).toHaveTextContent('1시간 10분째')
    expect(within(idle).getByTestId('ai-agent-13-lead')).toHaveTextContent('맡은 일 없음')
  })

  test('자리 막대는 AI 마다 slotLimit 칸을 쓴다 (WP-1754)', async () => {
    renderAgents('/me/ai-tasks?view=agents&scope=all', [
      createAiAgentStatus(31, 'AI 하나', { slotLimit: 1, slotsUsed: 1 }),
      createAiAgentStatus(32, 'AI 다섯', { slotLimit: 5, slotsUsed: 2 }),
    ])
    const slots = (id: number) => screen.findByTestId(`ai-agent-${id}-slots`)
    const cells = (el: HTMLElement) => el.querySelectorAll('[aria-hidden] > span').length
    const one = await slots(31)
    const five = await slots(32)
    expect(one).toHaveTextContent('1/1')
    expect(cells(one)).toBe(1)
    expect(five).toHaveTextContent('2/5')
    expect(cells(five)).toBe(5)
  })

  // 상한이 5 를 넘으면 칸 대신 비율 막대 하나 — 칸이 열을 넘치던 문제(WP-2239)
  test('상한이 5 를 넘으면 자리 막대는 칸 없이 비율 막대 하나다 (WP-2239)', async () => {
    renderAgents('/me/ai-tasks?view=agents&scope=all', [createAiAgentStatus(33, 'AI 스물', { slotLimit: 20, slotsUsed: 3 })])
    const el = await screen.findByTestId('ai-agent-33-slots')
    expect(el).toHaveTextContent('3/20')
    expect(el.querySelectorAll('[aria-hidden] > span').length).toBe(1)
    const bar = within(el).getByTestId('ai-agent-33-slots-bar')
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('15%')
  })

  // 옛 API 응답(WP-1754 전)에는 agents[].slotLimit 이 없다 — 최상위 slotLimit, 그것도 없으면 5 칸으로 그린다(WP-1775).
  test('agents[].slotLimit 이 없으면 최상위 slotLimit, 그것도 없으면 5 칸을 쓴다 (WP-1775)', async () => {
    const legacy = (id: number, name: string) => {
      const status: Partial<ReturnType<typeof createAiAgentStatus>> = createAiAgentStatus(id, name, { slotsUsed: 1 })
      delete status.slotLimit
      return status
    }
    const cells = (el: HTMLElement) => el.querySelectorAll('[aria-hidden] > span').length
    const first = renderAgents('/me/ai-tasks?view=agents&scope=all', [], 200, { agents: [legacy(41, 'AI 옛')], slotLimit: 3 })
    const top = await screen.findByTestId('ai-agent-41-slots')
    expect(top).toHaveTextContent('1/3')
    expect(cells(top)).toBe(3)
    first.unmount()

    renderAgents('/me/ai-tasks?view=agents&scope=all', [], 200, { agents: [legacy(42, 'AI 옛2')] })
    const none = await screen.findByTestId('ai-agent-42-slots')
    expect(none).toHaveTextContent('1/5')
    expect(cells(none)).toBe(5)
  })

  test('상태 칩 건수와 누르면 그 상태만, 다시 누르면 해제(URL roster)', async () => {
    const { user, location } = renderAgents('/me/ai-tasks?view=agents&scope=all')
    await screen.findByTestId('ai-agent-11')
    expect(screen.getByTestId('ai-roster-count-all')).toHaveTextContent(/^4$/)
    expect(screen.getByTestId('ai-roster-count-needs')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-roster-count-offline')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-roster-count-working')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-roster-count-idle')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-roster-count-blocked')).toHaveTextContent(/^0$/)

    await user.click(screen.getByTestId('ai-roster-chip-needs'))
    await waitFor(() => expect(location()).toMatch(/[?&]roster=needs/))
    expect(rowOrder(document.body, /^ai-agent-\d+$/)).toEqual(['ai-agent-11'])
    expect(screen.getByTestId('ai-roster-chip-needs')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByTestId('ai-roster-chip-blocked'))
    const empty = await screen.findByTestId('ai-agents-empty')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty).toHaveTextContent('이 상태의 AI가 없습니다')
    expect(empty).toHaveTextContent('다른 상태 필터를 고르거나 필터를 지워 보세요.')
    expect(screen.getByTestId('ai-agents-empty-reset')).toHaveTextContent('필터 지우기')

    await user.click(screen.getByTestId('ai-roster-chip-blocked'))
    await waitFor(() => expect(new URL(location(), 'http://x').searchParams.has('roster')).toBe(false))
    expect(rowOrder(document.body, /^ai-agent-\d+$/)).toHaveLength(4)
  })

  // WP-1955: 작업 중 행이 있는 AI 는 막힌 행이 있어도 「작업 중」, 막힌 건수는 상태 칸에 따로 보인다.
  test('작업 중 행이 있으면 차단 행이 있어도 작업 중, 차단 수는 상태 아래 따로 (WP-1955)', async () => {
    renderAgents('/me/ai-tasks?view=agents&scope=all', [
      createAiAgentStatus(51, 'AI 개발자9', { works: [
        createAiAgentWork({ number: 1824, title: '부하 개요', state: 'BLOCKED', note: '선행 WP-1823 머지 대기', stateChangedAt: minutesAgo(600) }),
        createAiAgentWork({ number: 1929, title: '지금 하는 일', stateChangedAt: minutesAgo(20) }),
      ] }),
      createAiAgentStatus(52, 'AI 개발자10', { works: [createAiAgentWork({ number: 1927, state: 'BLOCKED', stateChangedAt: minutesAgo(30) })] }),
    ])
    const busy = await screen.findByTestId('ai-agent-51')
    expect(within(busy).getByTestId('ai-agent-51-state')).toHaveTextContent('작업 중')
    expect(within(busy).getByTestId('ai-agent-51-lead')).toHaveTextContent('WP-1929지금 하는 일')
    expect(within(busy).getByTestId('ai-agent-51-blocked')).toHaveTextContent('차단 1')
    // 막힌 행도 맡은 일 칩으로 남는다.
    expect(within(busy).getByTestId('ai-agent-51-work-WP-1824')).toBeInTheDocument()
    // 대표 상태가 차단됨이면 따로 세지 않는다(배지가 이미 말한다).
    const stuck = screen.getByTestId('ai-agent-52')
    expect(within(stuck).getByTestId('ai-agent-52-state')).toHaveTextContent('차단됨')
    expect(within(stuck).queryByTestId('ai-agent-52-blocked')).not.toBeInTheDocument()
    // 상태 칩 건수는 대표 상태 기준 — 차단됨은 52 한 명뿐.
    expect(screen.getByTestId('ai-roster-count-blocked')).toHaveTextContent(/^1$/)
    expect(screen.getByTestId('ai-roster-count-working')).toHaveTextContent(/^1$/)
  })

  test('상태 필터 0건 빈 상태에서 「필터 지우기」를 누르면 roster 파라미터를 지우고 목록을 복구한다 (WP-3107)', async () => {
    const { user, location } = renderAgents('/me/ai-tasks?view=agents&scope=all&roster=blocked')
    const empty = await screen.findByTestId('ai-agents-empty')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty).toHaveTextContent('이 상태의 AI가 없습니다')
    expect(empty).toHaveTextContent('다른 상태 필터를 고르거나 필터를 지워 보세요.')

    await user.click(screen.getByTestId('ai-agents-empty-reset'))
    await waitFor(() => {
      const sp = new URL(location(), 'http://x').searchParams
      expect(sp.has('roster')).toBe(false)
      expect(sp.get('view')).toBe('agents')
      expect(sp.get('scope')).toBe('all')
    })
    expect(rowOrder(document.body, /^ai-agent-\d+$/)).toHaveLength(4)
  })

  test('나와 관련에 AI가 없으면 4요소 안내와 「전체 보기」 버튼으로 scope=all 전환 (WP-3107)', async () => {
    const { user, location, seen } = renderAgents('/me/ai-tasks?view=agents', [])
    const empty = await screen.findByTestId('ai-agents-empty')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty).toHaveTextContent('내 관련 이슈를 진행 중인 AI가 없습니다')
    expect(empty).toHaveTextContent('「전체」에서 모든 AI를 볼 수 있습니다.')

    await user.click(screen.getByTestId('ai-agents-empty-all'))
    await waitFor(() => {
      const sp = new URL(location(), 'http://x').searchParams
      expect(sp.get('scope')).toBe('all')
      expect(sp.get('view')).toBe('agents')
    })
    await waitFor(() => expect(seen.at(-1)?.get('scope')).toBe('ALL'))
  })

  test('전체 범위에서도 AI 구성원이 없으면 버튼 없이 안내만 보인다 (WP-3107)', async () => {
    renderAgents('/me/ai-tasks?view=agents&scope=all', [])
    const empty = await screen.findByTestId('ai-agents-empty')
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty).toHaveTextContent('AI 구성원이 없습니다')
    expect(empty).toHaveTextContent('워크스페이스에 AI 구성원이 추가되면 여기에 표시됩니다.')
    expect(within(empty).queryByRole('button')).not.toBeInTheDocument()
  })

  test('불러오기 실패는 오류 안내', async () => {
    renderAgents('/me/ai-tasks?view=agents', ROSTER, 500)
    expect(await screen.findByTestId('ai-agents-error')).toHaveTextContent('AI 현황을 불러오지 못했습니다')
  })
})

// 무소식(WP-2689) — /me/ai-tasks 는 마지막 보고 칸(AgentLastReport)이 경고를 그리므로 상태 배지에는 무소식 표시를 달지 않는다(두 번 나오지 않게).
describe('stale 대표 작업 행', () => {
  const bot = { id: 9, username: 'bot', name: '봇', kind: 'AGENT' as const }
  const staleIssue = () =>
    createIssue({ id: 801, number: 21, projectKey: 'WP', assignees: [bot], agentWork: [createAgentWork({ worker: bot, state: 'WORKING', stale: true, updatedAt: minutesAgo(300) })] })

  test.each([
    ['데스크톱 표', <AiTasksTable key="t" items={[staleIssue()]} />],
    ['모바일 목록', <AiTasksMobileList key="m" items={[staleIssue()]} />],
  ])('%s — 배지에는 무소식 표시가 없고 마지막 보고 칸에 하나만 있다', (_n, ui) => {
    render(<MemoryRouter>{ui}</MemoryRouter>)
    expect(screen.queryByTestId('ai-row-801-state-stale')).toBeNull()
    expect(screen.queryByTestId('agent-stale-mark')).toBeNull()
    expect(screen.getAllByTitle(STALE_TOOLTIP)).toHaveLength(1)
    expect(screen.getByTestId('ai-row-801-last')).toHaveAttribute('title', STALE_TOOLTIP)
  })
})

// 마지막 보고 칸의 미시작·담당 AI 오프라인 경고(WP-3006) — 표·모바일 목록이 같은 글·툴팁·색을 보인다.
describe('마지막 보고 칸 미시작·오프라인(WP-3006)', () => {
  const bot = { id: 9, username: 'bot', name: '봇', kind: 'AGENT' as const }
  const rowOf = (work: Parameters<typeof createAgentWork>[0]) =>
    createIssue({ id: 810, number: 31, projectKey: 'WP', assignees: [bot], agentWork: [createAgentWork({ worker: bot, ...work })] })
  const last = () => screen.getByTestId('ai-row-810-last')

  describe.each(['데스크톱 표', '모바일 목록'])('%s', (name) => {
    const show = (work: Parameters<typeof createAgentWork>[0]) =>
      render(<MemoryRouter>{name === '데스크톱 표' ? <AiTasksTable items={[rowOf(work)]} /> : <AiTasksMobileList items={[rowOf(work)]} />}</MemoryRouter>)

    test('작업 예정 + unreported → 노란 ⚠ 와 상대 시각, 툴팁은 넘겨받고 이후 시작 보고 없음', () => {
      show({ state: 'SUBMITTED', tool: null, updatedAt: minutesAgo(121), unreported: true })
      expect(last()).toHaveTextContent(/^2시간 전$/)
      expect(last()).toHaveAttribute('title', '넘겨받고 2시간 전 이후 시작 보고 없음')
      expect(last().querySelector('svg')).not.toBeNull()
      expect(last()).toHaveClass('text-warning-text')
    })

    test('오프라인 + 끊긴 시각 → 빨간 「AI 오프라인」, 툴팁에 끊긴 시각', () => {
      show({ state: 'WORKING', workerOffline: true, workerOfflineSince: minutesAgo(185) })
      expect(last()).toHaveTextContent(/^AI 오프라인$/)
      expect(last()).toHaveAttribute('title', '담당 AI 오프라인 — 3시간 전부터 연결 끊김')
      expect(last().querySelector('svg')).not.toBeNull()
      expect(last()).toHaveClass('text-destructive')
    })

    test('오프라인 + 끊긴 시각 모름(null·누락) → 하루 넘게 연결 없음 툴팁', () => {
      show({ state: 'WORKING', workerOffline: true, workerOfflineSince: null })
      expect(last()).toHaveAttribute('title', OFFLINE_NO_SINCE_TOOLTIP)
    })

    test.each([
      ['작업 예정 + 미시작', { state: 'SUBMITTED' as const, tool: null, unreported: true, updatedAt: minutesAgo(130) }],
      ['작업 중 + 무소식', { state: 'WORKING' as const, stale: true, updatedAt: minutesAgo(300) }],
    ])('오프라인이면 %s 보다 먼저 — 오프라인만 보인다', (_n, work) => {
      show({ ...work, workerOffline: true, workerOfflineSince: minutesAgo(185) })
      expect(last()).toHaveTextContent(/^AI 오프라인$/)
      expect(screen.queryByTitle(STALE_TOOLTIP)).toBeNull()
      expect(screen.queryByTitle(/시작 보고 없음/)).toBeNull()
    })

    test('10분 전 보고한 작업 중·1시간 전 작업 예정(unreported 아님)은 경고가 없다', () => {
      show({ state: 'WORKING', updatedAt: minutesAgo(10) })
      expect(last()).toHaveTextContent(/^10분 전$/)
      expect(last()).not.toHaveClass('text-warning-text')
      expect(last()).not.toHaveClass('text-destructive')
      expect(last().querySelector('svg')).toBeNull()
    })

    test('1시간 전 넘겨받은 작업 예정(unreported 아님)은 노랑·빨강 경고도 시작 보고 없음 툴팁도 없다', () => {
      const { container } = show({ state: 'SUBMITTED', tool: null, updatedAt: minutesAgo(60), unreported: false })
      expect(container.querySelector('.text-warning-text')).toBeNull()
      expect(container.querySelector('.text-destructive')).toBeNull()
      expect(screen.queryByTitle(/시작 보고 없음/)).toBeNull()
      expect(screen.queryByText('AI 오프라인')).toBeNull()
    })
  })

  // reportLine 이 시각을 주는 행(멈춘 워크플로우 실행) 이어도 담당 AI 가 오프라인이면 시각이 아니라 「AI 오프라인」 — 표·모바일 같은 규칙.
  test.each(['데스크톱 표', '모바일 목록'])('%s — 멈춘 실행 행이어도 담당 AI 오프라인이면 시각 대신 「AI 오프라인」', (name) => {
    const issue = createIssue({
      id: 810, number: 31, projectKey: 'WP', assignees: [bot],
      workflowSuspended: { nodeKey: 'n1', nodeName: '검토', suspendReason: null, suspendedAt: minutesAgo(30) },
      agentWork: [createAgentWork({ worker: bot, state: 'WORKING', workerOffline: true, workerOfflineSince: minutesAgo(185) })],
    })
    render(<MemoryRouter>{name === '데스크톱 표' ? <AiTasksTable items={[issue]} /> : <AiTasksMobileList items={[issue]} />}</MemoryRouter>)
    expect(last()).toHaveTextContent(/^AI 오프라인$/)
    expect(last()).toHaveClass('text-destructive')
    expect(screen.queryByText('30분 전')).toBeNull()
  })

  test('표·모바일 — 멈춘 실행 행의 담당 AI 가 온라인이면 멈춘 시각만 보인다', () => {
    const issue = createIssue({
      id: 810, number: 31, projectKey: 'WP', assignees: [bot],
      workflowSuspended: { nodeKey: 'n1', nodeName: '검토', suspendReason: null, suspendedAt: minutesAgo(30) },
      agentWork: [createAgentWork({ worker: bot, state: 'WORKING' })],
    })
    render(<MemoryRouter><AiTasksTable items={[issue]} /></MemoryRouter>)
    expect(last()).toHaveTextContent(/^30분 전$/)
  })

  test('표 — 미시작이 아닌 작업 예정 행은 마지막 보고 칸에 「—」', () => {
    render(<MemoryRouter><AiTasksTable items={[rowOf({ state: 'SUBMITTED', tool: null, updatedAt: minutesAgo(60), unreported: false })]} /></MemoryRouter>)
    expect(screen.queryByTestId('ai-row-810-last')).toBeNull()
    expect(screen.getByTestId('ai-row-810-last-wrap')).toHaveTextContent(/^—$/)
  })

  test('표 — 가족 머리의 작업 예정 행은 가족 보고가 아닌 자기 시각으로 미시작을 보인다', () => {
    const issue = createIssue({
      id: 810, number: 31, projectKey: 'WP', assignees: [bot],
      aiGroup: { epicNumber: null, size: 2, epicChildCount: 0, epicChildDoneCount: 0, family: { lastReportAt: minutesAgo(5), stale: false } },
      agentWork: [createAgentWork({ worker: bot, state: 'SUBMITTED', tool: null, updatedAt: minutesAgo(180), unreported: true })],
    })
    render(<MemoryRouter><AiTasksTable items={[issue]} /></MemoryRouter>)
    expect(last()).toHaveTextContent(/^3시간 전$/)
    expect(last()).toHaveAttribute('title', '넘겨받고 3시간 전 이후 시작 보고 없음')
  })
})

// 행 ⋯ 메뉴(WP-2834) — 표·모바일 목록 모든 행 끝에 ⋯ 가 있고, 서버가 viewerCanCancel 로 표시한 행에서만 「작업 기록 정리…」가 보인다.
describe('AI 위임 작업 행 ⋯ 메뉴(WP-2834)', () => {
  const cancelUrl = (n: number) => `/api/v1/projects/WP/issues/${n}/agent-work/9/cancel`
  /** 끊긴(정리 가능) 행 하나 + 정리 불가 행 하나. */
  const stuckRows = (): IssueResponse[] => [
    createIssue({
      id: 901, number: 901, projectKey: 'WP', title: '끊긴 작업', status: 'IN_PROGRESS', assignees: [agent],
      agentWork: [createAgentWork({ state: 'WORKING', stale: true, viewerCanCancel: true })],
    }),
    createIssue({
      id: 902, number: 902, projectKey: 'WP', title: '정상 작업', status: 'IN_PROGRESS', assignees: [agent],
      agentWork: [createAgentWork({ state: 'WORKING', viewerCanCancel: false })],
    }),
  ]

  test('표의 모든 행에 ⋯ 가 있고, viewerCanCancel 행에서만 「작업 기록 정리…」가 보인다', async () => {
    const { user } = renderAiTasks('/me/ai-tasks', stuckRows())
    await screen.findByTestId('ai-row-901')
    expect(screen.getByTestId('ai-row-901-more')).toBeInTheDocument()
    expect(screen.getByTestId('ai-row-902-more')).toBeInTheDocument()

    await user.click(screen.getByTestId('ai-row-901-more'))
    expect(await screen.findByTestId('ai-row-901-cancel-9')).toHaveTextContent('작업 기록 정리…')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('ai-row-901-menu')).not.toBeInTheDocument())

    await user.click(screen.getByTestId('ai-row-902-more'))
    await screen.findByTestId('ai-row-902-menu')
    expect(screen.queryByTestId('ai-row-902-cancel-9')).not.toBeInTheDocument()
  })

  test('⋯ 는 칸을 더하지 않는다 — 표 헤더 수는 그대로 10', async () => {
    renderAiTasks('/me/ai-tasks', stuckRows())
    await screen.findByTestId('ai-row-901')
    expect(document.querySelectorAll('thead th')).toHaveLength(10)
  })

  test('정리하면 목록을 다시 읽어 그 행이 빠진다', async () => {
    let listCalls = 0
    const calls: string[] = []
    const handlers = [
      http.get(LIST, () => {
        listCalls += 1
        return HttpResponse.json(createIssueSearchResponse(listCalls === 1 ? stuckRows() : stuckRows().slice(1)))
      }),
      http.get(COUNTS, () => HttpResponse.json(createAiTaskCounts({ all: 2 }))),
      http.post(cancelUrl(901), () => (calls.push('post'), HttpResponse.json({ canceled: true }))),
    ]
    const { user } = renderScreen(<AiDelegatedTasksPage />, { path: '/me/ai-tasks', handlers })
    await screen.findByTestId('ai-row-901')
    await user.click(screen.getByTestId('ai-row-901-more'))
    await user.click(await screen.findByTestId('ai-row-901-cancel-9'))
    await user.click(within(await screen.findByRole('alertdialog')).getByTestId('agent-work-9-cancel-confirm'))
    await waitFor(() => expect(calls).toEqual(['post']))
    await waitFor(() => expect(screen.queryByTestId('ai-row-901')).not.toBeInTheDocument())
    expect(screen.getByTestId('ai-row-902')).toBeInTheDocument()
    expect(listCalls).toBeGreaterThanOrEqual(2)
  })

  test('모바일 목록 행에도 ⋯ 가 있고 같은 조건으로 「작업 기록 정리…」가 보인다', async () => {
    const { user } = renderScreen(<AiTasksMobileList items={stuckRows()} />)
    expect(screen.getByTestId('ai-row-902-more')).toBeInTheDocument()
    await user.click(screen.getByTestId('ai-row-901-more'))
    expect(await screen.findByTestId('ai-row-901-cancel-9')).toHaveTextContent('작업 기록 정리…')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('ai-row-901-menu')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('ai-row-902-more'))
    await screen.findByTestId('ai-row-902-menu')
    expect(screen.queryByTestId('ai-row-902-cancel-9')).not.toBeInTheDocument()
  })

  // 모바일 에픽 묶음 머리 — 에픽 자신의 AI 작업이 있으면(상태·무소식·마지막 보고를 보이므로) ⋯ 가 있고, 「에픽 없음」 묶음에는 없다.
  test('모바일 에픽 묶음 머리에도 ⋯ 와 「작업 기록 정리…」가 있고, 「에픽 없음」 머리에는 ⋯ 가 없다', async () => {
    const epicType = makeEpicType()
    const rows = [
      createIssue({
        id: 910, number: 910, projectKey: 'WP', title: '끊긴 에픽', type: epicType, status: 'IN_PROGRESS', assignees: [agent],
        aiGroup: { epicNumber: 910, size: 2, epicChildCount: 1, epicChildDoneCount: 0 },
        agentWork: [createAgentWork({ state: 'WORKING', stale: true, viewerCanCancel: true })],
      }),
      createIssue({
        id: 911, number: 911, projectKey: 'WP', title: '하위 작업', status: 'IN_PROGRESS', assignees: [agent],
        parent: { number: 910, title: '끊긴 에픽', type: epicType, status: 'IN_PROGRESS' },
        aiGroup: { epicNumber: 910, size: 2, epicChildCount: 1, epicChildDoneCount: 0 },
        agentWork: [createAgentWork({ state: 'WORKING' })],
      }),
      createIssue({
        id: 920, number: 920, projectKey: 'WP', title: '에픽 없는 작업', status: 'IN_PROGRESS', assignees: [agent],
        aiGroup: { epicNumber: null, size: 1, epicChildCount: 0, epicChildDoneCount: 0 },
        agentWork: [createAgentWork({ state: 'WORKING' })],
      }),
    ]
    const { user } = renderScreen(<AiTasksMobileList items={rows} />)
    expect(screen.getByTestId('ai-epic-910')).toBeInTheDocument()
    const more = within(screen.getByTestId('ai-epic-910')).getByTestId('ai-row-910-more')
    await user.click(more)
    expect(await screen.findByTestId('ai-row-910-cancel-9')).toHaveTextContent('작업 기록 정리…')
    await user.keyboard('{Escape}')
    const noEpic = screen.getByTestId('ai-no-epic-WP')
    expect(within(noEpic).queryByRole('button', { name: /더 보기$/ })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------- 결과 안내 영역(WP-2877)

describe('AI 위임 작업 결과 안내 (WP-2877)', () => {
  const status = () => screen.getByTestId('ai-tasks-result-status')

  test('첫 진입은 읽지 않고, 빠른 필터를 바꾸면 그 칩 건수를 읽는다', async () => {
    const { user } = renderAiTasks()
    await screen.findByTestId('ai-row-418')
    await screen.findByTestId('ai-quick-count-blocked')
    expect(status()).toHaveAttribute('role', 'status')
    expect(status()).toHaveTextContent(/^$/)

    await user.click(screen.getByTestId('ai-quick-blocked'))
    await waitFor(() => expect(status()).toHaveTextContent(/^이슈별 · 차단됨 3건$/))
  })

  test('AI별 보기로 바꾸면 AI 수를 읽고, 이슈별에 있는 동안은 AI 현황을 부르지 않는다', async () => {
    const { user, seen } = renderAgents('/me/ai-tasks')
    await screen.findByTestId('ai-row-412')
    expect(seen).toHaveLength(0)

    await user.click(screen.getByTestId('ai-view-agents'))
    await screen.findByTestId('ai-agent-11')
    await waitFor(() => expect(status()).toHaveTextContent(/^AI별 · 전체 4명$/))
  })

  // 목록 첫 페이지가 500 이고 건수는 성공이면 화면은 오류 안내라 읽지 않는다(건수만 보고 읽으면 오류 화면에서 「차단됨 3건」을 읽는다).
  test('목록 조회가 실패하면(건수는 성공) 읽지 않고 오류 안내가 보인다', async () => {
    const handlers = [
      http.get(LIST, () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
      http.get(COUNTS, () => HttpResponse.json(createAiTaskCounts({ all: 6, blocked: 3 }))),
    ]
    const { user } = renderScreen(<AiDelegatedTasksPage />, { path: '/me/ai-tasks', handlers })
    await screen.findByTestId('ai-tasks-error')
    await screen.findByTestId('ai-quick-count-blocked')
    await user.click(screen.getByTestId('ai-quick-blocked'))
    await waitFor(() => expect(screen.getByTestId('ai-quick-blocked')).toHaveAttribute('aria-pressed', 'true'))
    await screen.findByTestId('ai-tasks-error')
    expect(status()).toHaveTextContent(/^$/)
  })

  // 범위를 바꾸면 영역이 새 범위의 건수로 채워진다 — 범위별로 다른 counts 를 주어 이전 범위 값이 아님을 가른다.
  test('범위를 전체로 바꾸면 새 범위의 건수를 읽는다', async () => {
    const handlers = [
      http.get(LIST, () => HttpResponse.json(createIssueSearchResponse(ROWS))),
      http.get(COUNTS, ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get('scope') === 'ALL' ? createAiTaskCounts({ all: 9 }) : createAiTaskCounts({ all: 6 }),
        ),
      ),
    ]
    const { user } = renderScreen(<AiDelegatedTasksPage />, { path: '/me/ai-tasks', handlers })
    await screen.findByTestId('ai-row-418')
    await user.click(screen.getByTestId('ai-scope-all'))
    await waitFor(() => expect(status()).toHaveTextContent(/^이슈별 · 미완료 9건$/))
  })

  // staleTime(30초)이 지난 캐시 범위로 돌아오면 캐시 값이 바로 오고 새로 받기가 뒤따른다 — 같은 키에선 소리 내어 한 번만 읽으므로 옛 건수가 아닌 새 건수를 읽어야 한다.
  test('캐시된 범위로 돌아오면 옛 건수가 아니라 새로 받은 건수를 읽는다', async () => {
    let mine = 6
    const handlers = [
      http.get(LIST, () => HttpResponse.json(createIssueSearchResponse(ROWS))),
      http.get(COUNTS, ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get('scope') === 'ALL' ? createAiTaskCounts({ all: 9 }) : createAiTaskCounts({ all: mine }),
        ),
      ),
    ]
    const { user } = renderScreen(<AiDelegatedTasksPage />, { path: '/me/ai-tasks', handlers })
    await screen.findByTestId('ai-row-418')
    await user.click(screen.getByTestId('ai-scope-all'))
    await waitFor(() => expect(status()).toHaveTextContent(/^이슈별 · 미완료 9건$/))

    mine = 7
    // 캐시를 낡게(staleTime 30초 경과) 만든다 — 시계만 31초 앞으로 민다.
    const realNow = Date.now.bind(Date)
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 31_000)
    try {
      await user.click(screen.getByTestId('ai-scope-mine'))
      await waitFor(() => expect(status()).toHaveTextContent(/^이슈별 · 미완료 7건$/))
    } finally {
      spy.mockRestore()
    }
  })

  // 리뷰 후속 #2831 — 페이지에 30초 넘게 머문 뒤에도 키가 그대로인 항목(칩만 바꿀 때의 건수, AI별 상태 필터의 명단)은
  // 관찰자가 다시 받지 않으므로 기다리지 않고 읽는다. 시각 신선도는 보기가 막 다시 받으려는 항목(키·보기가 바뀐 때)에만 쓴다.
  test('30초 넘게 머문 뒤 빠른 필터를 바꿔도 칩 건수를 읽는다', async () => {
    const { user } = renderAiTasks()
    await screen.findByTestId('ai-row-418')
    await screen.findByTestId('ai-quick-count-blocked')
    const realNow = Date.now.bind(Date)
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 31_000)
    try {
      await user.click(screen.getByTestId('ai-quick-blocked'))
      await waitFor(() => expect(status()).toHaveTextContent(/^이슈별 · 차단됨 3건$/))
    } finally {
      spy.mockRestore()
    }
  })

  test('30초 넘게 머문 뒤 AI별 상태 필터를 바꿔도 AI 수를 읽는다', async () => {
    const { user } = renderAgents('/me/ai-tasks?view=agents&scope=all')
    await screen.findByTestId('ai-agent-11')
    const realNow = Date.now.bind(Date)
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 31_000)
    try {
      await user.click(screen.getByTestId('ai-roster-chip-needs'))
      await waitFor(() => expect(status()).toHaveTextContent(/^AI별 · .+ 1명$/))
    } finally {
      spy.mockRestore()
    }
  })

  // 리뷰 후속 #2830 — 안내 영역이 쿼리 관찰자를 두면 안 쓰는 보기의 캐시가 gc 되지 않고 AI별 30초 갱신 타이머가 둘이 된다.
  // 영역은 캐시 상태만 구독하므로, 각 쿼리의 관찰자는 그 보기의 것 하나뿐이고 보기를 떠나면 0 이다.
  test('안내 영역은 쿼리 관찰자를 두지 않는다 — 관찰자는 보고 있는 보기의 것뿐이다', async () => {
    const { user, queryClient } = renderAgents('/me/ai-tasks')
    await screen.findByTestId('ai-row-412')
    const observers = (key: readonly unknown[]) =>
      queryClient.getQueryCache().findAll({ queryKey: key }).reduce((n, q) => n + q.getObserversCount(), 0)
    expect(observers(['ai-tasks', 'counts'])).toBe(1)
    expect(observers(['ai-tasks', 'list'])).toBe(1)

    await user.click(screen.getByTestId('ai-view-agents'))
    await screen.findByTestId('ai-agent-11')
    await waitFor(() => expect(status()).toHaveTextContent(/^AI별 · 전체 4명$/))
    expect(observers(['ai-agents'])).toBe(1)
    expect(observers(['ai-tasks'])).toBe(0)

    await user.click(screen.getByTestId('ai-view-issues'))
    await screen.findByTestId('ai-row-412')
    expect(observers(['ai-agents'])).toBe(0)
  })

  test('건수 조회가 실패하면 읽지 않는다', async () => {
    const handlers = [
      http.get(LIST, () => HttpResponse.json(createIssueSearchResponse(ROWS))),
      http.get(COUNTS, () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
    ]
    const { user } = renderScreen(<AiDelegatedTasksPage />, { path: '/me/ai-tasks', handlers })
    await screen.findByTestId('ai-row-418')
    await user.click(screen.getByTestId('ai-quick-blocked'))
    await waitFor(() => expect(screen.getByTestId('ai-quick-blocked')).toHaveAttribute('aria-pressed', 'true'))
    expect(status()).toHaveTextContent(/^$/)
  })
})
