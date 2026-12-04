// 이슈 상세 「이력」 탭 활동 타임라인·부모 상태 표시 — 페이지 테스트(WP-980).
// 날짜 포맷(#320)·enum 한국어 매핑(#157)·상태 이전 문구(WP-809)·유형별 아이콘(#313)·접기/펼치기(#341)·부모 상태 이름(WP-869)은
// 모두 상세 응답 → 문구·개수로 브라우저 없이 판정되므로 e2e/pages/projects/activity-timeline.spec.ts 에서 옮겼다(그 spec 은 지웠다).
// 화면 컴포넌트 테스트(WP-1002) — 상세 화면 전체 대신 그 판정을 가진 컴포넌트만 띄운다: 이력은 활동 탭 묶음(IssueBodyTabs),
// 부모 상태는 속성 레일의 부모 칸(IssueParentSlot). 값은 상세 화면이 넘기는 것과 같은 상세 응답(createIssueDetail)의 필드다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ComponentProps } from 'react'
import { describe, expect, test } from 'vitest'

import type { WorkflowNodeView, WorkflowPathStep } from '@/lib/workflow'
import { renderScreen } from '@/test/renderScreen'
import type { IssueDetailResponse, IssueHistoryEntry } from '@/types/issue'

import { createHistoryEntry, createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { NOT_CONNECTED_DEVELOPMENT } from '../../../e2e/factories/issueDevelopment.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'
import { createMember } from '../../../e2e/factories/project.factory'
import { IssueBodyTabs } from './components/IssueBodyTabs'
import { IssueParentSlot } from './components/IssueParentSlot'

const KEY = 'WP'
const OWNER = createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' })

/** 상세의 부모 칸만 띄운다 — 상세 화면이 summary.parent 를 그대로 넘기는 것과 같다(일반 이슈 = 「상위 에픽」). */
function openDetail(detail: IssueDetailResponse) {
  return renderScreen(
    <IssueParentSlot projectKey={KEY} issueNumber={detail.summary.number} parent={detail.summary.parent ?? null} isSubtask={false} />,
    { path: `/projects/${KEY}/issues/1` },
  )
}

/** 이력 탭을 열고 활동 타임라인 목록을 돌려준다 — 활동 섹션은 「이력」 탭 안에 있다(#343). 코멘트 탭의 작성창이 멤버를 부른다. */
/** 실행 없음 응답 모양(서버 IssueWorkflowView). */
const NO_RUN = { runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }

async function openHistory(
  history: IssueHistoryEntry[],
  workflowRun?: { path: WorkflowPathStep[]; currentNode: WorkflowNodeView | null },
  extra: Pick<ComponentProps<typeof IssueBodyTabs>, 'scheduleSource' | 'createdAt'> = {},
) {
  const detail = createIssueDetail({ history })
  // 타임라인이 이슈 id 로 실행을 구독한다 — 실행을 주면 그 path·지금 단계를, 안 주면 실행 없음 응답을 쓴다.
  const run = workflowRun ? { ...NO_RUN, runId: 1, status: 'RUNNING', ...workflowRun } : NO_RUN
  const runHandlers = [
    http.get(`/api/v1/issues/${detail.summary.id}/workflow`, () => HttpResponse.json(run)),
    // 활동 탭 묶음이 개발 정보(WP-2341)도 조회한다 — 연결 안 됨(개발 탭 없음)으로 답한다.
    http.get(`/api/v1/projects/${KEY}/issues/1/development`, () => HttpResponse.json(NOT_CONNECTED_DEVELOPMENT)),
  ]
  const view = renderScreen(
    <IssueBodyTabs projectKey={KEY} issueNumber={1} issueId={detail.summary.id} comments={detail.comments} history={detail.history} canReact {...extra} />,
    { path: `/projects/${KEY}/issues/1`, handlers: [http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([OWNER])), ...runHandlers] },
  )
  await view.user.click(screen.getByRole('tab', { name: /이력/ }))
  const timeline = await screen.findByRole('list', { name: '활동 타임라인' })
  return { ...view, timeline }
}

describe('활동 타임라인 — 표시 문구', () => {
  // #320: toLocaleString('ko-KR') 잔재로 초까지 나오던 회귀 — UTC 시각을 KST 분 단위로 보인다.
  test('날짜는 초 없이 분 단위(YYYY-MM-DD HH:mm)로 보인다', async () => {
    const { timeline } = await openHistory([createHistoryEntry({ id: 20, actorName: '사람 사용자', createdAt: '2026-06-07T00:22:52Z' })])
    const item = within(timeline).getAllByRole('listitem')[0]
    expect(item).toHaveTextContent('2026-06-07 09:22')
    expect(item.textContent).not.toMatch(/\d{1,2}:\d{2}:\d{2}/)
  })

  // #157: 백엔드 영문 enum 이 그대로 노출되지 않고, 두 이벤트 분기·부모 설정(WP-862)이 매핑 함수를 거쳐 그려지는지.
  test('상태·우선순위·부모 변경 이력이 한국어 표시명으로 보인다', async () => {
    const { timeline } = await openHistory([
      createHistoryEntry({ id: 1, eventType: 'STATUS_CHANGED', fromValue: 'TODO', toValue: 'IN_PROGRESS' }),
      createHistoryEntry({ id: 4, eventType: 'PRIORITY_CHANGED', fromValue: 'LOW', toValue: 'HIGH' }),
      createHistoryEntry({
        id: 5,
        eventType: 'PARENT_CHANGED',
        fromValue: null,
        toValue: JSON.stringify({ from: null, to: { number: 68, title: 'r76 에픽' } }),
      }),
    ])
    expect(timeline).toHaveTextContent('할 일 → 진행 중')
    expect(timeline).toHaveTextContent('낮음 → 높음')
    expect(timeline).toHaveTextContent(`부모를 「r76 에픽」(${KEY}-68)으로 설정`)
    expect(timeline.textContent).not.toMatch(/TODO|IN_PROGRESS/)
  })

  // WP-808: 예전 행은 범주 코드(TODO), 새 행은 상태 이름 — 섞여 와도 각자 읽힌다.
  test('예전 이력 코드는 범주 라벨, 새 이력은 상태 이름으로 보인다', async () => {
    const { timeline } = await openHistory([createHistoryEntry({ id: 1, eventType: 'STATUS_CHANGED', fromValue: 'TODO', toValue: '검토 중' })])
    expect(timeline).toHaveTextContent('할 일 → 검토 중')
    expect(timeline.textContent).not.toContain('TODO')
  })

  // WP-809: 상태 삭제로 옮겨진 이슈는 사용자 변경과 구분되는 「상태 이전」 문구와 아이콘.
  test('STATUS_MIGRATED 이력은 상태 삭제로 문구와 아이콘을 보인다', async () => {
    const { timeline } = await openHistory([
      createHistoryEntry({ id: 1, eventType: 'STATUS_MIGRATED', actorName: '김리드', fromValue: '코드 리뷰 중', toValue: '진행 중' }),
    ])
    expect(timeline).toHaveTextContent("상태 이전: 상태 삭제로 '코드 리뷰 중' → '진행 중'")
    expect(timeline.querySelector('li svg[aria-hidden="true"]')).not.toBeNull()
  })

  // #313: 이벤트 유형별 아이콘이 각 항목에 빠짐없이 붙는다.
  test('이벤트 유형별 아이콘이 각 항목에 그려진다', async () => {
    const { timeline } = await openHistory([
      createHistoryEntry({ id: 10, eventType: 'STATUS_CHANGED' }),
      createHistoryEntry({ id: 11, eventType: 'ASSIGNEES_CHANGED', fromValue: null, toValue: JSON.stringify({ added: [{ id: 1, name: '홍길동' }], removed: [] }) }),
      createHistoryEntry({ id: 12, eventType: 'LABELS_CHANGED', fromValue: null, toValue: JSON.stringify({ added: [{ name: 'bug' }], removed: [] }) }),
    ])
    const items = within(timeline).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    for (const item of items) expect(item.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  })
})

describe('활동 타임라인 — 접기/펼치기 (#341)', () => {
  const entries = (n: number) => Array.from({ length: n }, (_, i) => createHistoryEntry({ id: i + 1, eventType: 'STATUS_CHANGED' }))

  test('MAX(5) 이하면 더 보기 없이 전부 보인다', async () => {
    const { timeline } = await openHistory(entries(5))
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(5)
    expect(screen.queryByRole('button', { name: /더 보기/ })).not.toBeInTheDocument()
  })

  test('MAX 를 넘으면 최근 5건 + 「이전 N건 더 보기」, 펼치면 전부 + 접기, 접으면 다시 5건', async () => {
    const { timeline, user } = await openHistory(entries(8))
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(5)
    await user.click(screen.getByRole('button', { name: '이전 3건 활동 더 보기' }))
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(8)
    expect(screen.queryByRole('button', { name: '이전 3건 활동 더 보기' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '활동 이력 접기' }))
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByRole('button', { name: '이전 3건 활동 더 보기' })).toBeInTheDocument()
  })
})

// WP-869: 부모 표시가 범주만 알아 사용자 정의 상태(「검토 중」)를 보이지 못했다.
describe('이슈 상세 — 부모 상태 (WP-869)', () => {
  test('부모 표시에 상태 이름과 상태 색 아이콘이 보인다', async () => {
    openDetail(
      createIssueDetail({
        summary: createIssue({
          id: 1,
          number: 1,
          parent: { number: 5, title: '결제 개편 에픽', type: makeEpicType(), status: 'IN_PROGRESS', statusId: 12, statusName: '검토 중', statusColor: 'PURPLE' },
        }),
      }),
    )
    const slot = screen.getByTestId('issue-parent-slot')
    expect(within(slot).getByTestId('parent-badge-5')).toHaveTextContent('결제 개편 에픽')
    const status = within(slot).getByTestId('issue-parent-status')
    expect(status).toHaveTextContent(/^검토 중$/)
    expect(status.querySelector('svg')).toHaveClass('text-purple-700')
  })

  test('구 서버 응답(상태 이름 없음)이면 범주 라벨을 보인다', async () => {
    openDetail(
      createIssueDetail({ summary: createIssue({ id: 1, number: 1, parent: { number: 5, title: '결제 개편 에픽', type: makeEpicType(), status: 'DONE' } }) }),
    )
    expect(within(screen.getByTestId('issue-parent-slot')).getByTestId('issue-parent-status')).toHaveTextContent(/^완료$/)
  })
})

// 워크플로우 이동 기록(WP-1989) — 실행 path 의 단계 진입을 이력 줄로 바꿔 변경 이력과 시간순으로 섞는다.
describe('활동 타임라인 — 워크플로우 이동 기록', () => {
  const who = (id: number, name: string) => ({ id, username: name, name, kind: 'AGENT' as const })
  // 서버 모양 — path 에는 지금 단계가 없고, 지금 단계는 currentNode 로 따로 온다.
  const path: WorkflowPathStep[] = [
    { key: 'triage', name: '분류', outcome: 'done', actor: who(2, '팀장AI'), enteredAt: '2026-06-07T00:16:00Z', leftAt: '2026-06-07T01:02:00Z' },
  ]
  const currentNode = { key: 'dev', name: '구현', type: 'task', roleKey: null, assignees: [], enteredAt: '2026-06-07T01:02:00Z', nodeRunStatus: 'ACTIVE' as const, instructions: null }
  const run = { path, currentNode }
  const mid = createHistoryEntry({ id: 9, actorName: '사람', createdAt: '2026-06-07T01:00:00Z', eventType: 'PRIORITY_CHANGED', fromValue: 'LOW', toValue: 'HIGH' })

  test('시작과 이동이 이력에 섞이고 AI 행 표식이 붙는다(최신순이면 이동이 위)', async () => {
    const { timeline, user } = await openHistory([mid], run)
    // 실행 조회는 타임라인이 따로 하므로 이동 줄이 섞여 들어올 때까지 기다린다.
    await within(timeline).findByText(/옮겼습니다/)
    await user.click(screen.getByTestId('activity-order-newest'))
    const items = within(timeline).getAllByRole('listitem')
    // 최신순: 분류 → 구현 이동(10:02, 행위자는 분류를 마친 팀장AI) → 우선순위(10:00) → 시작(09:16, 행위자 없음)
    expect(items[0]).toHaveTextContent('팀장AI 단계를 분류 → 구현 (으)로 옮겼습니다')
    expect(items[0]).toHaveAttribute('data-agent', 'true')
    expect(items[1]).toHaveTextContent('낮음 → 높음')
    expect(items[2]).toHaveTextContent('워크플로우를 시작했습니다 — 분류')
    expect(items[2]).not.toHaveAttribute('data-agent', 'true')
    // 오래된 순으로 돌리면 뒤집힌다.
    await user.click(screen.getByTestId('activity-order-oldest'))
    expect(within(timeline).getAllByRole('listitem')[0]).toHaveTextContent('워크플로우를 시작했습니다')
  })

  // WP-2185 — 일정이 만든 이슈는 이력 탭에도 어느 워크플로우 일정이 만들었는지 한 줄 남는다(생성 시각, 시작 줄보다 먼저).
  test('일정이 만든 이슈는 만든 기록이 시작 줄 앞에 보이고 영어 키가 없다', async () => {
    const started = { ...currentNode, key: 'explore', name: '탐색', enteredAt: '2026-06-07T00:16:00Z' }
    const { timeline } = await openHistory([], { path: [], currentNode: started }, {
      scheduleSource: { workflowId: 3, workflowName: '결함 탐색' },
      createdAt: '2026-06-07T00:16:00Z',
    })
    await within(timeline).findByText(/워크플로우를 시작했습니다/)
    const items = within(timeline).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('시스템이 워크플로우 「결함 탐색」 일정으로 이 이슈를 만들었습니다')
    expect(items[0]).toHaveTextContent('2026-06-07 09:16')
    expect(items[1]).toHaveTextContent('워크플로우를 시작했습니다 — 탐색')
    expect(timeline.textContent).not.toMatch(/schedule|workflowName/i)
  })

  test('사람이 만든 이슈(일정 출처 없음)에는 만든 기록 줄이 없다', async () => {
    const { timeline } = await openHistory([mid], undefined, { scheduleSource: null, createdAt: '2026-06-07T00:00:00Z' })
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(1)
    expect(timeline.textContent).not.toContain('일정으로')
  })

  test('workflowRun 이 없으면 예전 이력 그대로', async () => {
    const { timeline } = await openHistory([mid])
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(1)
  })
})
