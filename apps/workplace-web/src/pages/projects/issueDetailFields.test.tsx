// 이슈 상세 사이드 필드(담당자·구독·시작일·마일스톤·상태·상위 에픽·하위 이슈) — 페이지 테스트(WP-971).
// 피커 선택 → PATCH/PUT/POST payload, 응답 → 화면 반영, 실패 토스트, 조건부 렌더(비활성 구성원·AGENT 배지·완료 에픽 안내)는
// 브라우저 없이 판정되므로 e2e/pages/projects/{assignees,watch,issue-start-date-milestone,epic-hierarchy,projects,issue-list}.spec.ts 에서 옮겼다.
// 긴 이름 한 줄(@layout)·키보드 구독 뒤 포커스 유지(@input)는 E2E 에 남는다.
// 화면 테스트(WP-1002) — 이슈 상세 화면만 renderIssueDetailScreen 으로 띄운다(App·인증 부팅·앱 셸 없이). 속성 레일·본문·활동이 상세 재조회로 이어져 화면 단위로 둔다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test } from 'vitest'

import { openIssueDetailScreen, renderIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { issueDetailSubHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { API, type Call, projectScreen, toCall } from '@/test/kits/projects/projectScreens'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { gate } from '@/test/loadErrorRetry'
import type { IssueDetailResponse, IssueResponse } from '@/types/issue'
import type { IssueRecurrence } from '@/types/issueRecurrence'
import type { MilestoneResponse } from '@/types/milestone'
import type { UserSummary } from '@/types/user'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeEpicType, systemTypes } from '../../../e2e/factories/issueType.factory'
import { createAgentMember, createMember } from '../../../e2e/factories/project.factory'
import { statusFieldsOf, withCustomStatuses } from '../../../e2e/factories/projectStatus.factory'


const KEY = 'WP'
const ISSUE = `${API}/projects/${KEY}/issues/1`

const USER1: UserSummary = { id: 1, username: 'testuser', name: '테스트 사용자', kind: 'HUMAN' }
const USER2: UserSummary = { id: 2, username: 'second', name: '두번째 멤버', kind: 'HUMAN' }
const OWNER1 = createMember({ userId: 1, username: USER1.username, name: USER1.name, role: 'OWNER' })

/**
 * 이슈 1 상세를 띄운다 — detail 은 가변(ref.current)이라 쓰기 핸들러가 바꾸면 재조회에 반영된다.
 * members: 프로젝트 멤버(담당자 피커·권한), extra: 테스트별 핸들러(앞에 두어 우선한다).
 */
async function openDetail(
  detail: IssueDetailResponse,
  { members = [OWNER1], extra = [], search }: { members?: ReturnType<typeof createMember>[]; extra?: RequestHandler[]; search?: (url: URL) => IssueResponse[] } = {},
) {
  const ref = { current: detail }
  const calls: Call[] = []
  const view = renderIssueDetailScreen(`/projects/${KEY}/issues/1`, {
    handlers: [
      ...extra,
      http.get(`${API}/projects/${KEY}/members`, () => HttpResponse.json(members)),
      http.get(`${API}/projects/${KEY}/types`, () => HttpResponse.json(systemTypes())),
      ...issueDetailSubHandlers({ key: KEY, number: 1, detail: () => ref.current }),
      ...projectScreen(KEY, { search }).handlers,
    ],
  })
  await screen.findByTestId('issue-title-heading', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  return { ...view, ref, calls }
}

const detailWith = (summary: Partial<IssueResponse>, rest: Partial<IssueDetailResponse> = {}) =>
  createIssueDetail({ summary: createIssue({ id: 1, number: 1, ...summary }), ...rest })

describe('담당자(다중)', () => {
  // 빈 상태에서 두 명을 체크하고 닫으면 PATCH {add:[1,2],remove:[]} 한 번, 토스트, 사이드바에 두 사람이 이름·아바타로 보인다.
  test('미지정에서 두 명을 고르고 닫으면 PATCH {add:[1,2]} 와 토스트, 상세에 두 사람이 보인다', async () => {
    const puts: unknown[] = []
    const members = [OWNER1, createMember({ userId: 2, username: USER2.username, name: USER2.name, role: 'MEMBER' })]
    const { user, ref } = await openDetail(detailWith({ title: '담당자 미지정', assignees: [] }), {
      members,
      extra: [
        http.patch(`${ISSUE}/assignees`, async ({ request }) => {
          const { add, remove } = (await request.json()) as { add: number[]; remove: number[] }
          puts.push({ add, remove })
          const updated = [USER1, USER2].filter((u) => add.includes(u.id))
          ref.current = { ...ref.current, summary: { ...ref.current.summary, assignees: updated } }
          return HttpResponse.json(updated)
        }),
      ],
    })
    expect(screen.getByTestId('issue-assignees')).toHaveTextContent('미지정')
    // 접근 이름에 보이는 값이 붙는다(WP-853).
    expect(screen.getByRole('button', { name: '담당자 편집: 미지정' })).toBeInTheDocument()

    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await screen.findByTestId('assignee-picker')
    expect(screen.getByRole('dialog', { name: '담당자 선택' })).toBeInTheDocument()
    await user.click(screen.getByTestId(`assignee-option-${USER1.id}`))
    await user.click(screen.getByTestId(`assignee-option-${USER2.id}`))
    await user.keyboard('{Escape}')

    await waitFor(() => expect(puts).toEqual([{ add: [1, 2], remove: [] }]))
    expect(await screen.findByText('담당자를 저장했습니다')).toBeInTheDocument()
    expect(await screen.findByTestId(`issue-assignee-${USER1.id}`)).toHaveTextContent(USER1.name)
    expect(screen.getByTestId(`issue-assignee-${USER2.id}`)).toHaveTextContent(USER2.name)
    expect(screen.getByTestId('assignee-picker-trigger')).toHaveAccessibleName(`담당자 편집: ${USER1.name}, ${USER2.name}`)
    expect(screen.getAllByTestId(`user-avatar-${USER1.id}`).length).toBeGreaterThan(0)
    expect(screen.getAllByTestId(`user-avatar-${USER2.id}`).length).toBeGreaterThan(0)
  })

  // 기존 담당자를 모두 해제하면 PATCH {remove:[1]} 와 미지정 표시.
  test('기존 담당자를 모두 해제하면 PATCH {remove:[1]} 와 「미지정」으로 돌아간다', async () => {
    const puts: unknown[] = []
    const { user, ref } = await openDetail(detailWith({ title: '담당자 보유', assignees: [USER1] }), {
      extra: [
        http.patch(`${ISSUE}/assignees`, async ({ request }) => {
          puts.push(await request.json())
          ref.current = { ...ref.current, summary: { ...ref.current.summary, assignees: [] } }
          return HttpResponse.json([])
        }),
      ],
    })
    expect(screen.getByTestId(`issue-assignee-${USER1.id}`)).toBeInTheDocument()
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByTestId(`assignee-option-${USER1.id}`))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [], remove: [USER1.id] }]))
    expect(await screen.findByText('담당자를 저장했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('issue-assignees')).toHaveTextContent('미지정'))
  })

  // Phase 5(#20) → WP-2918: AGENT 멤버는 data-agent 로 구분되고, 검색 없는 구역 안에서는 배지를 달지 않는다(머리말이 AI 임을 말한다).
  test('AGENT 멤버는 피커 항목에 data-agent 가 붙고 검색이 없으면 구역 안에서 배지가 없다', async () => {
    const { user } = await openDetail(detailWith({ assignees: [] }), {
      members: [OWNER1, createAgentMember({ userId: 99, username: 'ai-agent', name: 'AI Agent' })],
    })
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    const human = await screen.findByTestId(`assignee-option-${USER1.id}`)
    expect(human).not.toHaveAttribute('data-agent', 'true')
    const agent = screen.getByTestId('assignee-option-99')
    expect(agent).toHaveAttribute('data-agent', 'true')
    expect(within(agent).queryByTestId('agent-badge')).not.toBeInTheDocument()
  })

  // WP-2918: 검색어가 없으면 사람 → AI · 그룹 → AI · 그룹 없음 구역, 구역 안 AI 행에는 배지·꼬리표 없음.
  test('검색이 없으면 사람·AI 그룹·그룹 없음 구역 머리말 순서로 나뉜다', async () => {
    const devGroup = { id: 5, name: '개발', sortOrder: 0 }
    const { user } = await openDetail(detailWith({ assignees: [] }), {
      members: [
        OWNER1,
        createAgentMember({ userId: 91, username: 'ai-free', name: '자유AI' }),
        createAgentMember({ userId: 92, username: 'ai-dev', name: '개발AI', agentGroup: devGroup }),
      ],
    })
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await screen.findByTestId(`assignee-option-${USER1.id}`)
    const headings = screen.getAllByTestId(/^assignee-section-/)
    expect(headings.map((h) => h.textContent)).toEqual(['사람', 'AI · 개발', 'AI · 그룹 없음'])
    expect(headings.map((h) => h.getAttribute('data-testid'))).toEqual([
      'assignee-section-human',
      'assignee-section-group-5',
      'assignee-section-ungrouped',
    ])
    // 행 순서도 구역 순서 — 사람, 개발AI, 자유AI.
    const rows = screen.getAllByTestId(/^assignee-option-\d+$/).map((r) => r.getAttribute('data-testid'))
    expect(rows).toEqual([`assignee-option-${USER1.id}`, 'assignee-option-92', 'assignee-option-91'])
    expect(screen.queryByTestId('agent-badge')).not.toBeInTheDocument()
    expect(screen.queryByTestId('assignee-group-92')).not.toBeInTheDocument()
  })

  // WP-2918: 검색 중에는 머리말이 사라지고 평평한 목록 — 그룹명으로도 찾고, AI 행에 배지+그룹 꼬리표가 붙는다.
  test('그룹명으로 검색하면 머리말 없이 그 그룹 AI 만 배지·꼬리표와 함께 보인다', async () => {
    const devGroup = { id: 5, name: '개발', sortOrder: 0 }
    const { user } = await openDetail(detailWith({ assignees: [] }), {
      members: [
        OWNER1,
        createAgentMember({ userId: 91, username: 'ai-free', name: '자유AI' }),
        createAgentMember({ userId: 92, username: 'ai-dev', name: '개발AI', agentGroup: devGroup }),
      ],
    })
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await screen.findByTestId('assignee-option-92')
    await user.type(screen.getByRole('textbox', { name: '멤버 검색' }), '개발')
    await waitFor(() => expect(screen.queryByTestId(`assignee-option-${USER1.id}`)).not.toBeInTheDocument())
    expect(screen.queryAllByTestId(/^assignee-section-/)).toHaveLength(0)
    expect(screen.queryByTestId('assignee-option-91')).not.toBeInTheDocument()
    const row = screen.getByTestId('assignee-option-92')
    expect(within(row).getByTestId('agent-badge')).toBeInTheDocument()
    expect(within(row).getByTestId('assignee-group-92')).toHaveTextContent('개발')
  })

  // WP-2918: 공백뿐인 검색어는 검색이 아니다 — 구역이 그대로 보인다.
  test('검색어가 공백뿐이면 구역을 그대로 보인다', async () => {
    const { user } = await openDetail(detailWith({ assignees: [] }), {
      members: [OWNER1, createAgentMember({ userId: 92, username: 'ai-dev', name: '개발AI' })],
    })
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await screen.findByTestId('assignee-option-92')
    await user.type(screen.getByRole('textbox', { name: '멤버 검색' }), '  ')
    expect(screen.getAllByTestId(/^assignee-section-/).map((h) => h.textContent)).toEqual(['사람', 'AI'])
  })

  // WP-487: 비활성 구성원은 후보에서 빠지고, 이미 담당 중이면 「비활성」 표시로 남아 해제만 된다(다시 체크 불가).
  test('비활성 구성원은 후보에서 빠지고, 담당 중인 비활성 구성원은 「비활성」 표시로 해제만 된다', async () => {
    const puts: unknown[] = []
    const { user } = await openDetail(detailWith({ assignees: [{ id: 3, username: 'left', name: '퇴사자', kind: 'HUMAN' }] }), {
      members: [
        createMember({ userId: 1, username: USER1.username, name: USER1.name, role: 'OWNER', active: true }),
        createMember({ userId: 2, username: USER2.username, name: USER2.name, role: 'MEMBER', active: false }),
        createMember({ userId: 3, username: 'left', name: '퇴사자', role: 'MEMBER', active: false }),
      ],
      extra: [
        http.patch(`${ISSUE}/assignees`, async ({ request }) => {
          puts.push(await request.json())
          return HttpResponse.json([])
        }),
      ],
    })
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    expect(await screen.findByTestId(`assignee-option-${USER1.id}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`assignee-option-${USER2.id}`)).not.toBeInTheDocument()
    const kept = screen.getByTestId('assignee-option-3')
    expect(within(kept).getByTestId('assignee-option-3-inactive')).toHaveTextContent('비활성')
    await user.click(within(kept).getByRole('checkbox'))
    await waitFor(() => expect(within(kept).getByRole('checkbox')).toBeDisabled())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(puts).toEqual([{ add: [], remove: [3] }]))
  })

  // WP-2918: 이미 담당인 비활성 AI(keepIds)는 구역에 남고 「(비활성)」 표시가 유지된다.
  test('이미 담당인 비활성 AI 는 AI 구역에 남고 「비활성」 표시가 붙는다', async () => {
    const { user } = await openDetail(
      detailWith({ assignees: [{ id: 93, username: 'old-ai', name: '옛AI', kind: 'AGENT' }] }),
      {
        members: [
          OWNER1,
          createAgentMember({ userId: 93, username: 'old-ai', name: '옛AI', active: false }),
          createAgentMember({ userId: 94, username: 'off-ai', name: '꺼진AI', active: false }),
        ],
      },
    )
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    const kept = await screen.findByTestId('assignee-option-93')
    expect(within(kept).getByTestId('assignee-option-93-inactive')).toHaveTextContent('비활성')
    expect(screen.queryByTestId('assignee-option-94')).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/^assignee-section-/).map((h) => h.textContent)).toEqual(['사람', 'AI'])
  })

  // WP-1080: 정지된 담당자는 피커를 열지 않아도 담당자 칸에서 흐린 이름 + 「비활성」 배지로 구분되고, 접근 이름에도 드러난다.
  test('정지된 담당자는 담당자 칸에 「비활성」 배지가 붙고 다른 담당자에는 없다', async () => {
    await openDetail(
      detailWith({ assignees: [{ ...USER1, active: true }, { id: 3, username: 'left', name: '퇴사자', kind: 'HUMAN', active: false }] }),
    )
    const inactive = await screen.findByTestId('issue-assignee-3')
    expect(within(inactive).getByTestId('issue-assignee-3-inactive')).toHaveTextContent('비활성')
    expect(within(inactive).getByTestId('user-avatar-3')).toHaveAttribute('data-inactive', 'true')
    expect(screen.queryByTestId(`issue-assignee-${USER1.id}-inactive`)).not.toBeInTheDocument()
    expect(screen.getByTestId('assignee-picker-trigger')).toHaveAccessibleName(`담당자 편집: ${USER1.name}, 퇴사자 (비활성)`)
  })
})

describe('구독(watch)', () => {
  // 구독 토글 → POST(구독)/DELETE(해제), aria-pressed·aria-label 이 바뀐다.
  test('구독을 누르면 POST 후 「구독 중」, 다시 누르면 DELETE 후 「구독」', async () => {
    let watchers: { userId: number; username: string; name: string }[] = []
    const calls: string[] = []
    const { user } = await openDetail(detailWith({ title: 'watch 대상' }), {
      extra: [
        http.get(`${ISSUE}/watchers`, () => HttpResponse.json(watchers)),
        http.post(`${ISSUE}/watch`, () => {
          calls.push('POST')
          watchers = [{ userId: 1, username: 'testuser', name: '테스트 사용자' }]
          return new HttpResponse(null, { status: 204 })
        }),
        http.delete(`${ISSUE}/watch`, () => {
          calls.push('DELETE')
          watchers = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const btn = screen.getByTestId('watch-toggle')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(btn).toHaveAttribute('aria-label', '구독')
    await user.click(btn)
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'true'))
    expect(btn).toHaveAttribute('aria-label', '구독 중')
    await user.click(btn)
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'false'))
    expect(btn).toHaveAttribute('aria-label', '구독')
    expect(calls).toEqual(['POST', 'DELETE'])
  })

  // WP-3328: 요청 중인 단추를 통째로 흐리면 초점 링까지 옅어진다 — 글자(구독자 수 포함)·테두리 색만 옅게 한다.
  test('구독 요청 중인 단추는 opacity 없이 색만 옅다', async () => {
    const held = gate()
    const { user } = await openDetail(detailWith({}), {
      extra: [
        http.post(`${ISSUE}/watch`, async () => {
          await held.promise
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const btn = screen.getByTestId('watch-toggle')
    await user.click(btn)
    await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'))
    expect(btn).toHaveClass('text-foreground/50', '[&_.text-muted-foreground]:text-muted-foreground/50')
    expect(btn).not.toHaveClass('opacity-50')
    held.release()
    await waitFor(() => expect(btn).not.toHaveAttribute('aria-busy'))
  })

  // 구독 변경이 500 이면 실패 토스트.
  test('구독 변경이 실패하면 「구독 상태를 변경하지 못했습니다」 토스트', async () => {
    const { user } = await openDetail(detailWith({}), {
      extra: [http.post(`${ISSUE}/watch`, () => HttpResponse.json({ status: 500, message: '' }, { status: 500 }))],
    })
    await user.click(screen.getByTestId('watch-toggle'))
    expect(await screen.findByText('구독 상태를 변경하지 못했습니다')).toBeInTheDocument()
  })
})

describe('시작일·마일스톤 피커 (#620)', () => {
  const milestone = (id: number, name: string): MilestoneResponse => ({
    id,
    projectId: 1,
    name,
    dueDate: '2026-08-01',
    description: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  })

  /** PATCH 를 받아 시작일·마일스톤을 반영하는 상세. held 를 주면 그것이 풀릴 때까지 저장을 붙잡는다. */
  async function openWithPatch(initial: Partial<IssueResponse> = {}, held?: Promise<unknown>) {
    const patches: Record<string, unknown>[] = []
    const state = { startDate: initial.startDate ?? null, milestoneId: initial.milestoneId ?? null }
    const summary = () => createIssue({ id: 1, number: 1, ...state })
    const view = await openDetail(createIssueDetail({ summary: summary() }), {
      extra: [
        http.get(`${API}/projects/${KEY}/milestones`, () => HttpResponse.json([milestone(1, 'v1.0 출시'), milestone(2, 'v2.0 출시')])),
        http.get(ISSUE, () => HttpResponse.json(createIssueDetail({ summary: summary() }))),
        http.patch(ISSUE, async ({ request }) => {
          const p = (await request.json()) as Record<string, unknown>
          patches.push(p)
          await held
          if (typeof p.startDate === 'string') state.startDate = p.startDate
          if (p.clearStartDate === true) state.startDate = null
          if (typeof p.milestoneId === 'number') state.milestoneId = p.milestoneId
          if (p.clearMilestone === true) state.milestoneId = null
          return HttpResponse.json(summary())
        }),
      ],
    })
    return { ...view, patches }
  }

  // 달력에서 10일을 고르면 PATCH {startDate: YYYY-MM-10} 이고 트리거·접근 이름이 그 날짜로 바뀐다.
  test('시작일을 고르면 PATCH {startDate} 가 나가고 트리거가 그 날짜로 바뀐다', async () => {
    const { user, patches } = await openWithPatch()
    const trigger = screen.getByTestId('start-date-trigger')
    expect(trigger).toHaveTextContent('없음')
    expect(screen.getByRole('button', { name: '시작일 선택: 없음' })).toBeInTheDocument()
    await user.click(trigger)
    const pop = await screen.findByTestId('start-date-popover')
    expect(screen.getByRole('dialog', { name: '시작일 선택' })).toBeInTheDocument()
    const day10 = [...pop.querySelectorAll<HTMLButtonElement>('[data-slot="calendar"] button[data-day]')].find((b) => b.textContent === '10')!
    await user.click(day10)
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].startDate).toMatch(/^\d{4}-\d{2}-10$/)
    expect(patches[0].clearStartDate).toBeFalsy()
    await waitFor(() => expect(screen.queryByTestId('start-date-popover')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('start-date-trigger')).toHaveTextContent('10일'))
    expect(screen.getByTestId('start-date-trigger')).toHaveAccessibleName(/^시작일 선택: \d{4}년 \d{1,2}월 10일$/)
  })

  // 마일스톤을 고르면 PATCH {milestoneId}, 트리거·접근 이름이 그 이름으로.
  test('마일스톤을 고르면 PATCH {milestoneId:2} 가 나가고 트리거가 「v2.0 출시」가 된다', async () => {
    const { user, patches } = await openWithPatch()
    expect(screen.getByTestId('milestone-picker-trigger')).toHaveTextContent('없음')
    expect(screen.getByRole('button', { name: '마일스톤 선택: 없음' })).toBeInTheDocument()
    await user.click(screen.getByTestId('milestone-picker-trigger'))
    expect(await screen.findByRole('dialog', { name: '마일스톤 선택' })).toBeInTheDocument()
    await user.click(await screen.findByTestId('milestone-option-2'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].milestoneId).toBe(2)
    expect(patches[0].clearMilestone).toBeFalsy()
    await waitFor(() => expect(screen.getByTestId('milestone-picker-trigger')).toHaveTextContent('v2.0 출시'))
    expect(screen.getByTestId('milestone-picker-trigger')).toHaveAccessibleName('마일스톤 선택: v2.0 출시')
    expect(screen.queryByTestId('milestone-picker-popover')).not.toBeInTheDocument()
  })

  // 연결된 마일스톤 행만 선택 표시(WP-368), 「없음」을 고르면 PATCH {clearMilestone:true}.
  test('연결된 마일스톤만 선택 표시되고, 해제하면 PATCH {clearMilestone:true} 후 「없음」', async () => {
    const { user, patches } = await openWithPatch({ milestoneId: 1 })
    await waitFor(() => expect(screen.getByTestId('milestone-picker-trigger')).toHaveTextContent('v1.0 출시'))
    await user.click(screen.getByTestId('milestone-picker-trigger'))
    expect(await screen.findByTestId('milestone-option-1')).toHaveClass('bg-selected', 'selection-bar')
    expect(screen.getByTestId('milestone-option-2')).not.toHaveClass('bg-selected')
    await user.click(screen.getByTestId('milestone-option-clear'))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].clearMilestone).toBe(true)
    await waitFor(() => expect(screen.getByTestId('milestone-picker-trigger')).toHaveTextContent('없음'))
  })

  // 저장 중 단추가 잠기며 초점이 body 로 빠져도, 저장이 끝나면 마일스톤 단추로 돌아온다(WP-3551).
  test.each([
    ['마일스톤', 'milestone-option-2', null],
    ['「없음」', 'milestone-option-clear', 1],
  ])('키보드로 %s 을 고르면 저장 뒤 초점이 마일스톤 단추에 있다', async (_label, option, milestoneId) => {
    const held = gate()
    const { user } = await openWithPatch({ milestoneId }, held.promise)
    const trigger = screen.getByTestId('milestone-picker-trigger')
    trigger.focus()
    await user.keyboard('{Enter}')
    ;(await screen.findByTestId(option)).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(trigger).toBeDisabled())
    await waitFor(() => expect(screen.queryByTestId('milestone-picker-popover')).not.toBeInTheDocument())
    // 테스트 DOM 은 막힌 단추에 초점을 그대로 둔다 — 브라우저처럼 body 로 뺀다.
    const other = screen.getByTestId('watch-toggle')
    other.focus()
    other.blur()
    expect(document.body).toHaveFocus()
    held.release()
    await waitFor(() => expect(trigger).toBeEnabled())
    await waitFor(() => expect(trigger).toHaveFocus())
  })
})

describe('상태 선택', () => {
  /** 상태를 바꾸면 응답·재조회가 새 상태를 돌려주는 상세. */
  async function openStatus(statuses = withCustomStatuses('대기', '검토 중'), initial: Partial<IssueResponse> = { status: 'IN_PROGRESS' }) {
    const patches: Record<string, unknown>[] = []
    let summary = createIssue({ id: 1, number: 1, title: '상태 바꿀 작업', ...initial })
    let history: IssueDetailResponse['history'] = []
    const view = await openDetail(createIssueDetail({ summary }), {
      extra: [
        http.get(`${API}/projects/${KEY}/statuses`, () => HttpResponse.json(statuses)),
        http.get(ISSUE, () => HttpResponse.json(createIssueDetail({ summary, history }))),
        http.patch(ISSUE, async ({ request }) => {
          const p = (await request.json()) as Record<string, unknown>
          patches.push(p)
          const from = summary.status
          summary = { ...summary, ...statusFieldsOf(p.statusId as number), ...(p.statusId === 12 ? { statusId: 12, statusName: '검토 중' } : {}) }
          history = [
            { id: 1, actorId: 1, actorName: 'Tester', actorKind: 'HUMAN', eventType: 'STATUS_CHANGED', fromValue: from, toValue: summary.status, createdAt: new Date().toISOString() },
          ]
          return HttpResponse.json(createIssueDetail({ summary, history }))
        }),
      ],
    })
    return { ...view, patches }
  }

  // WP-808: 선택지는 프로젝트 상태 이름(사용자 정의 포함) 순서, 고르면 PATCH 본문은 statusId(범주 status 아님).
  test('사용자 정의 상태 「검토 중」을 고르면 PATCH 본문이 statusId=12 이고 선택이 그 이름으로 바뀐다', async () => {
    const { user, patches } = await openStatus()
    const select = screen.getByTestId('issue-status-select')
    expect(select).toHaveTextContent('진행 중')
    await user.click(select)
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['할 일', '진행 중', '대기', '검토 중', '완료', '취소'])
    await user.click(screen.getByRole('option', { name: '검토 중' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].statusId).toBe(12)
    expect(patches[0]).not.toHaveProperty('status')
    await waitFor(() => expect(screen.getByTestId('issue-status-select')).toHaveTextContent('검토 중'))
  })

  // 필드 변경 성공 토스트(#323)와 활동 탭의 한국어 상태 변경 라벨.
  test('상태를 바꾸면 「이슈 필드가 업데이트되었습니다」 토스트와 이력 탭에 「할 일 → 진행 중」이 보인다', async () => {
    const { user, patches } = await openStatus(undefined, { status: 'TODO' })
    await user.click(screen.getByRole('combobox', { name: '상태' }))
    await user.click(await screen.findByRole('option', { name: '진행 중' }))
    await waitFor(() => expect(patches).toEqual([{ statusId: 2 }]))
    expect(await screen.findByText('이슈 필드가 업데이트되었습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /이력/ }))
    expect(await screen.findByText('상태 변경')).toBeInTheDocument()
    expect(screen.getByText(/할 일\s*→\s*진행 중/)).toBeInTheDocument()
  })
})

describe('에픽 계층', () => {
  const epicType = makeEpicType()

  // EPIC 상세: 부모 슬롯 없음, 하위 유형 셀렉트가 기본값(태스크)으로 채워져 바로 추가 가능(#605),
  // POST {title,typeId,parentNumber} → 하위 행과 진행률 0/1.
  test('에픽 상세에서 하위 이슈를 추가하면 POST {title,typeId:1,parentNumber:1} 후 하위 행과 진행률 0/1 이 보인다', async () => {
    const children: IssueResponse[] = []
    const posts: unknown[] = []
    const detail = () =>
      createIssueDetail({
        summary: createIssue({ id: 1, number: 1, title: '에픽 1', type: epicType, childCount: children.length, childDoneCount: 0 }),
        body: '',
      })
    const { user } = await openDetail(detail(), {
      extra: [
        http.get(ISSUE, () => HttpResponse.json(detail())),
        // 에픽 하위는 하위 목록 API 로 받는다(WP-1038).
        http.get(`${ISSUE}/children`, () => HttpResponse.json({ items: children, hiddenCount: 0 })),
        http.post(`${API}/projects/${KEY}/issues`, async ({ request }) => {
          const p = (await request.json()) as { title: string; typeId: number; parentNumber: number }
          posts.push(p)
          const child = createIssue({ id: 100, number: 100, title: p.title, parent: { number: 1, title: '에픽 1', type: epicType } })
          children.push(child)
          return HttpResponse.json(child)
        }),
      ],
    })
    expect(await screen.findByTestId('issue-children-section')).toBeInTheDocument()
    // 에픽은 상위 이니셔티브 칸을 가진다(WP-2511) — 「상위 에픽」 칸은 아니다.
    expect(screen.getByTestId('issue-parent-slot')).toHaveTextContent('상위 이니셔티브')
    expect(screen.getByRole('heading', { name: '하위 이슈', level: 3 })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('epic-child-type-select')).toHaveTextContent('태스크'))

    await user.type(screen.getByTestId('child-add-input'), '첫 스토리')
    const add = within(screen.getByTestId('child-add-form')).getByRole('button', { name: '추가' })
    expect(add).toBeEnabled()
    await user.click(add)
    await waitFor(() => expect(posts).toEqual([{ title: '첫 스토리', typeId: 1, parentNumber: 1 }]))
    expect(await screen.findByTestId('child-row-100')).toHaveTextContent('첫 스토리')
    await waitFor(() => expect(screen.getByTestId('child-progress-text')).toHaveTextContent('0/1'))
  })

  // WP-689: 완료 에픽에는 미완료 하위를 넣을 수 없다 — 추가 입력 대신 다시 열라는 안내.
  test('완료 에픽 상세는 하위 추가 입력 대신 「다시 열면 추가할 수 있습니다」 안내를 보인다', async () => {
    const child = createIssue({ id: 2, number: 2, title: '끝난 하위', status: 'DONE', parent: { number: 1, title: '끝난 에픽', type: epicType } })
    await openDetail(detailWith({ title: '끝난 에픽', status: 'DONE', type: epicType, childCount: 1, childDoneCount: 1 }), {
      extra: [http.get(`${ISSUE}/children`, () => HttpResponse.json({ items: [child], hiddenCount: 0 }))],
    })
    expect(await screen.findByTestId('child-row-2')).toBeInTheDocument()
    expect(screen.getByTestId('child-add-done-epic-hint')).toHaveTextContent(
      '완료된 에픽에는 하위 이슈를 추가할 수 없습니다. 에픽을 다시 열면 추가할 수 있습니다.',
    )
    expect(screen.queryByTestId('child-add-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('child-add-input')).not.toBeInTheDocument()
  })

  // 일반 이슈: 「상위 에픽」 슬롯에 번호를 넣어 저장하면 PATCH /parent {parentNumber:5}, 배지가 새 에픽으로.
  test('일반 이슈의 상위 에픽 슬롯에서 5 를 저장하면 PUT /parent {parentNumber:5} 후 에픽 배지가 보인다', async () => {
    const parentCalls: Call[] = []
    let parent: IssueResponse['parent'] = null
    const detail = () => createIssueDetail({ summary: createIssue({ id: 1, number: 1, title: '일반 이슈', parent }) })
    const { user } = await openDetail(detail(), {
      extra: [
        http.get(ISSUE, () => HttpResponse.json(detail())),
        http.all(`${ISSUE}/parent`, async ({ request }) => {
          parentCalls.push(await toCall(request))
          parent = { number: 5, title: '분기 에픽', type: epicType }
          return HttpResponse.json(detail())
        }),
      ],
    })
    expect(screen.getByTestId('issue-parent-slot')).toBeInTheDocument()
    expect(screen.getByText('상위 에픽')).toBeInTheDocument()
    expect(screen.getByTestId('epic-parent-empty')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-parent-edit'))
    await user.type(await screen.findByTestId('parent-number-input'), '5')
    await user.click(screen.getByTestId('parent-save'))
    await waitFor(() => expect(parentCalls.map((c) => c.body)).toEqual([{ parentNumber: 5 }]))
    expect(await screen.findByTestId('parent-badge-5')).toHaveTextContent('분기 에픽')
    expect(screen.queryByTestId('issue-parent-picker')).not.toBeInTheDocument()
  })
})

// WP-1314: 팀 이슈 상세에도 「AI 에게 맡기기」 칸 — 담당 AI 후보에서 골라 실행 일정을 저장하고, 남의 개인 비서 일정은 읽기 전용이다.
describe('AI 에게 맡기기(WP-1314)', () => {
  const RECURRENCE = `${ISSUE}/recurrence`
  const TEAM_AI = { id: 7, username: 'team-ai', name: '팀 AI', personalAssistant: false }

  test('후보의 팀 AI 로 매일 09:00 을 저장하면 PUT 에 agentUserId 가 실리고 요약이 「팀 AI · ↻ 매일 09:00」', async () => {
    const puts: unknown[] = []
    let saved: IssueRecurrence | null = null
    const { user } = await openDetail(detailWith({ title: '주간 보고' }), {
      extra: [
        http.get(RECURRENCE, () => (saved ? HttpResponse.json(saved) : new HttpResponse(null, { status: 204 }))),
        http.get(`${RECURRENCE}/agents`, () => HttpResponse.json([TEAM_AI])),
        http.put(RECURRENCE, async ({ request }) => {
          const body = (await request.json()) as { rrule: string; time: string; agentUserId: number }
          puts.push(body)
          saved = { ...body, enabled: true, nextRunAt: null, consecutiveFailures: 0, lastRunAt: null, agentName: '팀 AI', editable: true } satisfies IssueRecurrence
          return HttpResponse.json(saved)
        }),
      ],
    })
    const group = screen.getByTestId('property-group-ai')
    const trigger = await within(group).findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent('안 함')

    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    expect(screen.getByRole('dialog', { name: 'AI에게 맡기기 설정' })).toBeInTheDocument()
    await waitFor(() => expect(within(pop).getByRole('combobox', { name: '담당 AI' })).toHaveTextContent('팀 AI'))
    await user.click(within(pop).getByRole('button', { name: '매일' }))
    await user.click(within(pop).getByRole('button', { name: '저장' }))

    await waitFor(() => expect(puts).toEqual([{ rrule: 'FREQ=DAILY', time: '09:00', agentUserId: 7, skipHolidays: false }]))
    await waitFor(() => expect(within(group).getByTestId('task-recurrence-trigger')).toHaveAccessibleName('AI에게 맡기기: 팀 AI · ↻ 매일 09:00'))
  })

  test('남의 개인 비서 일정은 요약만 보이고, 열면 주인만 바꿀 수 있다는 안내와 함께 저장·끄기가 없다', async () => {
    const { user } = await openDetail(detailWith({ title: '주간 보고' }), {
      extra: [
        http.get(RECURRENCE, () =>
          HttpResponse.json({
            rrule: 'FREQ=WEEKLY;BYDAY=MO', time: '08:30', enabled: true, nextRunAt: null, consecutiveFailures: 0,
            lastRunAt: null, agentUserId: 5, agentName: '앨리스 비서', editable: false,
          }),
        ),
      ],
    })
    const trigger = await within(screen.getByTestId('property-group-ai')).findByTestId('task-recurrence-trigger')
    await waitFor(() => expect(trigger).toHaveAccessibleName('AI에게 맡기기: 앨리스 비서 · ↻ 매주 월 08:30'))
    // WP-1313: 「지금 실행」도 주인만 — 잠그고 이유를 보인다.
    expect(screen.getByTestId('task-recurrence-run-now')).toBeDisabled()
    expect(screen.getByTestId('task-recurrence-run-now-reason')).toHaveAccessibleName(/주인만 실행할 수 있습니다/)
    await user.click(trigger)
    const pop = await screen.findByTestId('task-recurrence-popover')
    expect(within(pop).getByTestId('task-recurrence-locked')).toHaveTextContent('주인만 일정을 바꾸거나 끌 수 있습니다')
    expect(within(pop).queryByRole('button', { name: '저장' })).toBeNull()
    expect(within(pop).queryByRole('button', { name: '일정 끄기' })).toBeNull()
  })
})

describe('주소의 번호 자리', () => {
  // GitLab 외부 이슈 트래커 링크(…/issues/WP-12)가 이슈 키로 열린다(WP-2343) — 번호만 쓰는 기존 주소는 위 테스트들이 그대로 지킨다.
  test('/projects/WP/issues/WP-12 로 열면 12번 이슈를 조회해 보인다', async () => {
    const detail = detailWith({ number: 12, title: '키 주소로 연 이슈' })
    const requests = recordRequests()
    await openIssueDetailScreen({ key: KEY, number: 12, detail, path: `/projects/${KEY}/issues/WP-12` })

    expect(await screen.findByText('키 주소로 연 이슈')).toBeInTheDocument()
    expect(requests.count('GET', `/api/v1/projects/${KEY}/issues/12`)).toBeGreaterThan(0)
    expect(requests.count('GET', `/api/v1/projects/${KEY}/issues/NaN`)).toBe(0)
  })
})
