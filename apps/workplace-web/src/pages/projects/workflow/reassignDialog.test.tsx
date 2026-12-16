// 담당 바꾸기 창(WP-2242) — 후보(역할 구성원)·지금 담당 처음 체크·바꾸기 비활성·요청 본문·STALE·후보 없음 안내.
// WP-2698: 범위 ANY — 부제·프로젝트 구성원 후보(비활성·지정 불가 제외)·빈 안내와 프로젝트 설정 링크.
// WP-2718 후속: 지정표 조회 실패는 빈 안내 대신 실패·다시 시도, 노드 키가 지금 정의에 없거나 unused 면 맞는 문구.
// WP-2718: view 를 못 읽은 폴백 — ROLE 은 비활성·지정 불가 제외, DIRECT 는 직접 지정 지정표에서 후보를 만들고 지정표 조회 중·실패·workflowId 없음도 지킨다.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { memberKeys } from '@/hooks/queries/useProjectMembers'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'

import { ReassignDialog } from './ReassignDialog'

const API = '/api/v1'
const member = (userId: number, name: string, kind: 'HUMAN' | 'AGENT' = 'HUMAN') => ({ userId, username: name, name, kind, role: 'MEMBER', createdAt: null })
const members = [member(1, '김'), member(2, '박'), member(3, '개발봇', 'AGENT'), member(4, '역할밖')]
const model = {
  schema: 's', shared: [], nodes: [], start: [], layout: [],
  roles: [{ key: 'dev', name: '개발자', memberUsernames: ['김', '박', '개발봇'] }],
}
const cur = [{ id: 1, username: '김', name: '김', kind: 'HUMAN' as const }]

function setup(opts: { memberList?: object[]; status?: number; body?: object; assignees?: typeof cur; roleUsernames?: string[]; viewStatus?: number; membersFail?: boolean; roleKey?: string | null; scope?: 'ROLE' | 'DIRECT' | 'ANY'; reassignCandidates?: { id: number; username: string; name: string; kind: 'HUMAN' | 'AGENT' }[]; workflowId?: number; assignments?: { users: { id: number; username: string; name: string; active: boolean }[]; nodeKey?: string; unused?: boolean } | { status: number } | 'pending' } = {}) {
  const posts: Record<string, unknown>[] = []
  // 직접 지정 지정표 조회 횟수(WP-2718) — workflowId 가 없으면 읽지 않는다는 것을 호출 카운터로 확인한다.
  const assignmentCalls = { count: 0 }
  // 이미 읽은 지정표를 다시 읽을 때만 실패시키는 스위치(WP-2718 후속)
  const ctl = { failAssignments: false, failMembers: opts.membersFail === true, membersGate: null as Promise<void> | null }
  // 프로젝트 구성원 조회 횟수·실패 스위치(WP-2724) — membersFail 이면 처음부터 500 으로 실패하고, ctl.failMembers 를 꺼 재시도 성공을 만든다.
  const membersCalls = { count: 0 }
  const onDone = vi.fn()
  const m = opts.roleUsernames ? { ...model, roles: [{ key: 'dev', name: '개발자', memberUsernames: opts.roleUsernames }] } : model
  const r = renderScreen(
    <ReassignDialog open onOpenChange={() => {}} issueId={7} projectKey="WP" revision={4}
      scope={opts.scope ?? (opts.roleKey === null ? 'DIRECT' : 'ROLE')} workflowId={opts.workflowId}
      node={{ key: 'impl', name: '구현', roleKey: opts.roleKey === undefined ? 'dev' : opts.roleKey }} model={m as never} currentAssignees={opts.assignees ?? cur} onDone={onDone} />,
    {
      handlers: [
        // 서버 view — reassignCandidates 가 없으면 옛 응답(폴백), 있으면 LIVE 후보(WP-2691)
        http.get(`${API}/issues/7/workflow`, () =>
          opts.viewStatus ? HttpResponse.json({ message: 'x' }, { status: opts.viewStatus }) : HttpResponse.json({ runId: 1, revision: 4, currentNode: { key: 'impl', type: 'human_task', assignees: cur, ...(opts.reassignCandidates ? { reassignCandidates: opts.reassignCandidates } : {}) } })),
        http.get(`${API}/projects/WP/members`, async () => {
          membersCalls.count += 1
          // 응답을 붙잡아 다시 부르는 중의 화면을 단언하게 한다(WP-2724)
          if (ctl.membersGate) await ctl.membersGate
          if (ctl.failMembers) return HttpResponse.json({ message: 'x' }, { status: 500 })
          return HttpResponse.json(opts.memberList ?? members)
        }),
        // 직접 지정 지정표(WP-2718) — DIRECT 폴백이 후보를 푸는 유일한 출처
        http.get(`${API}/workflows/:wid/assignments`, async () => {
          assignmentCalls.count += 1
          if (ctl.failAssignments) return HttpResponse.json({ message: 'x' }, { status: 500 })
          const a = opts.assignments
          if (a === 'pending') await delay('infinite')
          if (typeof a === 'object' && 'status' in a) return HttpResponse.json({ message: 'x' }, { status: a.status })
          return HttpResponse.json({ roles: [], nodes: [{ key: typeof a === 'object' && 'nodeKey' in a && a.nodeKey ? a.nodeKey : 'impl', name: '구현', users: typeof a === 'object' && 'users' in a ? a.users : [], unused: typeof a === 'object' && 'unused' in a ? a.unused === true : false }], warnings: [] })
        }),
        http.post(`${API}/issues/7/workflow/reassign`, async ({ request }) => {
          posts.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(opts.body ?? {}, { status: opts.status ?? 200 })
        }),
      ],
    },
  )
  return { ...r, posts, onDone, assignmentCalls, membersCalls, ctl }
}

describe('담당 바꾸기 창', () => {
  test('title_subtitle_candidatesOnlyRoleMembers_currentChecked', async () => {
    setup()
    expect(await screen.findByText('담당 바꾸기', { selector: '[data-slot="dialog-title"]' })).toBeInTheDocument()
    expect(screen.getByText('구현 · 개발자 역할')).toBeInTheDocument()
    const kim = await screen.findByRole('checkbox', { name: '김' })
    expect(kim).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '박' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '개발봇' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '역할밖' })).not.toBeInTheDocument()
    expect(screen.getByText('지금 담당')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })

  test('pickOther_sendsBody_toastClose', async () => {
    const { user, posts, onDone } = setup()
    await user.click(await screen.findByRole('checkbox', { name: '김' }))
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled() // 아무도 안 고름
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.type(screen.getByRole('textbox', { name: '남길 말' }), '휴가')
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2], comment: '휴가' }]))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('stale_409_callsOnDone', async () => {
    const { user, onDone } = setup({ status: 409, body: { errors: { code: 'WORKFLOW_STALE' }, message: 'x' } })
    await user.click(await screen.findByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('otherError_staysOpenWithAlert', async () => {
    const { user, onDone } = setup({ status: 422, body: { code: 'WORKFLOW_ASSIGNEE_UNCHANGED', message: '지금과 같아요' } })
    await user.click(await screen.findByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('지금과 같아요')
    expect(onDone).not.toHaveBeenCalled()
  })

  test('currentAssigneeLeftRole_notPreCheckedNorSent', async () => {
    const left = [...cur, { id: 4, username: '역할밖', name: '역할밖', kind: 'HUMAN' as const }]
    const { user, posts } = setup({ assignees: left })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    // 역할 밖 사람은 후보가 아니라 체크 대상이 아니고, 지금과 다른 집합이라 바꾸기는 켜진다.
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [1] }]))
  })

  test('onlyCurrentCandidate_showsGuideAndLink', async () => {
    setup({ roleUsernames: ['김'] })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '워크플로우 열기' })).toHaveAttribute('href', '/projects/WP/workflow')
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })

  test('liveCandidates_overrideStaleModel_pickSecondSendsItsId', async () => {
    // 모델(게시 스냅샷)엔 1명뿐이지만 서버 LIVE 후보는 2명 — 프로젝트 구성원 조회로 풀지 않고 그 값을 쓴다.
    const live = [cur[0], { id: 9, username: 'new', name: '새사람', kind: 'AGENT' as const }]
    const { user, posts } = setup({ roleUsernames: ['김'], reassignCandidates: live, memberList: [] })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: '새사람' }))
    await user.click(screen.getByRole('checkbox', { name: '김' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [9] }]))
  })

  // WP-2918 — 후보 목록도 사람 → AI · 그룹 → AI · 그룹 없음 구역으로 나뉜다(live 후보의 그룹은 프로젝트 구성원 응답에서 덧붙인다).
  test('liveCandidates_areSplitIntoHumanAndAiGroupSections_WP2918', async () => {
    const live = [
      cur[0],
      { id: 3, username: '개발봇', name: '개발봇', kind: 'AGENT' as const },
      { id: 8, username: '자유봇', name: '자유봇', kind: 'AGENT' as const },
    ]
    const memberList = [member(1, '김'), { ...member(3, '개발봇', 'AGENT'), agentGroup: { id: 5, name: '개발', sortOrder: 0 } }, { ...member(8, '자유봇', 'AGENT'), agentGroup: null }]
    setup({ reassignCandidates: live, memberList })
    await screen.findByRole('checkbox', { name: '김' })
    // 그룹은 구성원 응답이 오면 붙는다 — 오기 전엔 「AI」 한 구역이다.
    await waitFor(() => expect(screen.getAllByTestId(/^assignee-section-/).map((h) => h.textContent)).toEqual(['사람', 'AI · 개발', 'AI · 그룹 없음']))
    const list = screen.getByRole('list', { name: '역할 구성원' })
    expect(within(list).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['김', '개발봇', '자유봇'])
  })

  test('fallbackCandidates_areSplitIntoSections_WP2918', async () => {
    const memberList = [member(1, '김'), member(2, '박'), { ...member(3, '개발봇', 'AGENT'), agentGroup: { id: 5, name: '개발', sortOrder: 0 } }]
    setup({ viewStatus: 500, memberList })
    await screen.findByRole('checkbox', { name: '김' })
    expect(screen.getAllByTestId(/^assignee-section-/).map((h) => h.textContent)).toEqual(['사람', 'AI · 개발'])
  })

  test('directNode_liveCandidates_listedAndSubtitleSaysDirect_WP2697', async () => {
    // 역할 없이 직접 지정한 노드 — 모델에 역할 구성원이 없어도 서버 LIVE 후보로 고르고, 부제는 「역할」이 아니라 직접 지정이다.
    const live = [cur[0], { id: 2, username: '박', name: '박', kind: 'HUMAN' as const }]
    const { user, posts } = setup({ roleKey: null, reassignCandidates: live, memberList: [] })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(screen.getByText('구현 · 노드에 직접 지정')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: '직접 지정 구성원' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('checkbox', { name: '김' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2] }]))
  })

  test('directNodeOnlyCurrent_guideSaysDirectAssignment_WP2697', async () => {
    // 직접 지정 노드에 지금 담당뿐이면 역할이 아니라 「이 노드의 직접 지정」에 더하라고 안내한다.
    setup({ roleKey: null, reassignCandidates: cur })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 이 노드의 직접 지정에 사람을 더해 주세요.')).toBeInTheDocument()
    expect(screen.queryByText('바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).not.toBeInTheDocument()
  })

  test('liveCandidatesOnlyCurrent_showsGuide', async () => {
    setup({ reassignCandidates: cur })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '박' })).not.toBeInTheDocument()
  })

  test('viewRequestFails500_fallsBackToModelAndProjectMembers', async () => {
    // view 조회가 500 이어도 옛 방식(model memberUsernames + 프로젝트 구성원)으로 후보가 나온다.
    setup({ viewStatus: 500 })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '개발봇' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '역할밖' })).not.toBeInTheDocument()
  })

  test('viewRequestFails500_roleFallback_hidesInactiveAndUnassignableMembers', async () => {
    // 옛 방식(폴백)의 역할 후보도 서버 후보 규칙대로 비활성·지정 불가 구성원은 뺀다(WP-2718).
    const list = [member(1, '김'), member(2, '박'), member(3, '개발봇', 'AGENT'), { ...member(5, '정지'), active: false }, { ...member(6, '불가'), assignable: false }]
    setup({ viewStatus: 500, roleUsernames: ['김', '박', '개발봇', '정지', '불가'], memberList: list })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '개발봇' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '정지' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '불가' })).not.toBeInTheDocument()
  })

  test('viewRequestFails500_roleFallback_keepsUnassignableCurrentButDropsInactiveCurrent', async () => {
    // 지금 담당이 지정 불가면 남겨 뺄 수 있게 하고, 비활성이면 뺀다 — 비활성 담당은 본문에도 보내지 않는다(서버가 422).
    const list = [{ ...member(1, '김'), assignable: false }, member(2, '박'), { ...member(5, '정지'), active: false }]
    const assignees = [cur[0], { id: 5, username: '정지', name: '정지', kind: 'HUMAN' as const }]
    const { user, posts } = setup({ viewStatus: 500, roleUsernames: ['김', '박', '정지'], memberList: list, assignees })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(screen.queryByRole('checkbox', { name: '정지' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [1] }]))
  })

  test('viewRequestFails500_directFallback_listsAssignedTargetsOnly', async () => {
    // 직접 지정 노드의 폴백 — 지정표의 활성 직접 지정 대상 중 프로젝트 구성원만 후보(WP-2718).
    const list = [member(1, '김'), member(2, '박'), { ...member(5, '정지'), active: false }, member(3, '개발봇', 'AGENT')]
    const users = [
      { id: 1, username: '김', name: '김', active: true }, { id: 2, username: '박', name: '박', active: true },
      { id: 5, username: '정지', name: '정지', active: false }, { id: 99, username: '구성원아님', name: '구성원아님', active: true },
    ]
    const { user, posts } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users }, memberList: list })
    expect(await screen.findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(screen.getByText('구현 · 노드에 직접 지정')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '박' })).not.toBeChecked()
    expect(screen.queryByRole('checkbox', { name: '정지' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '구성원아님' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '개발봇' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('checkbox', { name: '김' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2] }]))
  })

  test('directFallback_assignmentsLoading_noGuideYet', async () => {
    // 지정표를 아직 못 읽었으면 후보를 모른다 — 안내 문구를 성급히 보이지 않는다.
    const { assignmentCalls } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: 'pending' })
    await waitFor(() => expect(assignmentCalls.count).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 100)) // 구성원 응답까지 도착할 시간 — 부재 확인이라 불가피한 고정 대기
    expect(screen.queryByText(/바꿀 수 있는 다른 구성원이 없습니다/)).not.toBeInTheDocument()
  })

  test('directFallback_assignmentsFails_showsLoadErrorAndRetry_notEmptyGuide', async () => {
    // 지정표 조회가 실패하면 후보를 모르는 것 — 「사람을 더해 주세요」 빈 안내로 설정을 고치러 보내지 않고 실패와 다시 시도를 보인다(WP-2718 후속).
    const { user, assignmentCalls } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { status: 500 } })
    expect(await screen.findByRole('alert')).toHaveTextContent('후보를 불러오지 못했습니다.')
    expect(screen.queryByText(/직접 지정에 사람을 더해 주세요\./)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '워크플로우 열기' })).not.toBeInTheDocument()
    const before = assignmentCalls.count
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(assignmentCalls.count).toBeGreaterThan(before))
  })

  test('fallbackRole_membersFails_showsLoadError_retryKeepsErrorAndFocus_thenListsCandidates', async () => {
    // 폴백(ROLE)에서 프로젝트 구성원 조회가 실패하면 후보를 모르는 것 — 빈 목록 대신 실패와 다시 시도를 보인다.
    // 다시 시도 중(응답 전)에도 안내·초점이 남고 빈 목록이 비치지 않으며, 응답이 오면 후보가 나온다(WP-2724).
    const { user, ctl, membersCalls } = setup({ viewStatus: 500, membersFail: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('후보를 불러오지 못했습니다.')
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
    const g = gate()
    ctl.membersGate = g.promise
    ctl.failMembers = false
    await clickRetryAndExpectErrorKept(user, 'reassign-load-error', () => membersCalls.count)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
    g.release()
    expect(await screen.findByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(screen.queryByText('후보를 불러오지 못했습니다.')).not.toBeInTheDocument()
  })

  test('directFallback_onlyMembersFail_retryRereadsMembersOnly', async () => {
    // 지정표는 읽었고 구성원만 실패 — 다시 시도는 실패한 구성원 조회만 다시 읽는다(WP-2724).
    const users = [{ id: 1, username: '김', name: '김', active: true }, { id: 2, username: '박', name: '박', active: true }]
    const { user, assignmentCalls, ctl } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users }, membersFail: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('후보를 불러오지 못했습니다.')
    await waitFor(() => expect(assignmentCalls.count).toBe(1))
    ctl.failMembers = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(assignmentCalls.count).toBe(1)
  })

  test('directFallback_bothFail_retryRereadsBoth', async () => {
    // 지정표·구성원이 둘 다 실패하면 다시 시도가 둘 다 다시 읽는다(WP-2724).
    const { user, membersCalls, assignmentCalls } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { status: 500 }, membersFail: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('후보를 불러오지 못했습니다.')
    await waitFor(() => expect(assignmentCalls.count).toBe(1))
    await waitFor(() => expect(membersCalls.count).toBe(1))
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(assignmentCalls.count).toBe(2))
    await waitFor(() => expect(membersCalls.count).toBe(2))
  })

  test('fallbackAny_membersFails_showsLoadErrorAndRetry', async () => {
    // ANY 도 같다 — 구성원 조회 실패를 「다른 구성원이 없습니다」로 읽히지 않게 한다(WP-2724).
    setup({ scope: 'ANY', membersFail: true })
    expect(await screen.findByRole('alert')).toHaveTextContent('후보를 불러오지 못했습니다.')
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.queryByText(/바꿀 수 있는 다른 구성원이 없습니다/)).not.toBeInTheDocument()
  })

  test('fallback_membersCachedThenRefetchFails_stillListsCandidates', async () => {
    // 이미 읽은 구성원을 다시 읽다 실패해도 캐시 값으로 후보를 보인다 — 값이 없을 때만 실패로 본다(WP-2724).
    const { queryClient, ctl, membersCalls } = setup({ viewStatus: 500 })
    expect(await screen.findByRole('checkbox', { name: '박' })).toBeInTheDocument()
    ctl.failMembers = true
    const before = membersCalls.count
    await queryClient.refetchQueries({ queryKey: memberKeys.all('WP') })
    await waitFor(() => expect(membersCalls.count).toBeGreaterThan(before))
    expect(screen.queryByText('후보를 불러오지 못했습니다.')).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '박' })).toBeInTheDocument()
  })

  test('directFallback_refetchFailsButAssignmentsCached_stillListsCandidates', async () => {
    // 이미 읽은 지정표를 다시 읽다 실패해도 캐시 값으로 후보를 보인다 — 실패 화면이 쓸 수 있는 후보를 가리지 않는다(WP-2718 후속).
    const users = [{ id: 1, username: '김', name: '김', active: true }, { id: 2, username: '박', name: '박', active: true }]
    const { queryClient, ctl, assignmentCalls } = setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users }, memberList: [member(1, '김'), member(2, '박')] })
    expect(await screen.findByRole('checkbox', { name: '박' })).toBeInTheDocument()
    ctl.failAssignments = true
    const before = assignmentCalls.count
    await queryClient.refetchQueries({ queryKey: ['workflows'] })
    await waitFor(() => expect(assignmentCalls.count).toBeGreaterThan(before))
    expect(screen.queryByText('후보를 불러오지 못했습니다.')).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '박' })).toBeInTheDocument()
  })

  test('directFallback_nodeMissingOrUnusedInLiveAssignments_showsStaleNodeGuide', async () => {
    // 실행이 고정한 버전의 노드 키가 지금 지정표에 없으면(키가 바뀜) 사람을 더하라는 안내가 맞지 않다 — 맞는 문구를 보인다(WP-2718 후속).
    setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users: [], nodeKey: 'renamed' } })
    expect(await screen.findByText(/직접 지정 노드가 아니라 후보를 찾을 수 없습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/직접 지정에 사람을 더해 주세요\./)).not.toBeInTheDocument()
  })

  test('directFallback_nodeUnused_showsStaleNodeGuide_evenWithOldUsers', async () => {
    const users = [{ id: 2, username: '박', name: '박', active: true }]
    setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users, unused: true } })
    expect(await screen.findByText(/직접 지정 노드가 아니라 후보를 찾을 수 없습니다/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '박' })).not.toBeInTheDocument()
  })

  test('directFallback_assignedNodeWithNoUsers_showsAddPeopleGuide', async () => {
    // 줄이 있고 사용 중인데 지정 인원이 비었으면 그때는 사람을 더하라는 기존 안내가 맞다.
    setup({ roleKey: null, viewStatus: 500, workflowId: 3, assignments: { users: [] } })
    expect(await screen.findByText(/직접 지정에 사람을 더해 주세요\./)).toBeInTheDocument()
  })

  test('directFallback_withoutWorkflowId_showsGuideWithoutReadingAssignments', async () => {
    const { assignmentCalls } = setup({ roleKey: null, viewStatus: 500 })
    expect(await screen.findByText(/직접 지정에 사람을 더해 주세요\./)).toBeInTheDocument()
    expect(assignmentCalls.count).toBe(0)
  })

  test('loading_noGuideYet', async () => {
    setup({ roleUsernames: ['김'] })
    // 첫 그림(view 로딩 중)에는 안내 문구가 없다.
    expect(screen.queryByText(/바꿀 수 있는 다른 구성원이 없습니다/)).not.toBeInTheDocument()
    expect(await screen.findByText(/바꿀 수 있는 다른 구성원이 없습니다/)).toBeInTheDocument()
  })

  test('anyScope_listsActiveProjectMembers_ignoresEmptyLive_WP2698', async () => {
    const list = [member(1, '김'), member(3, '개발봇', 'AGENT'), { ...member(5, '퇴사'), active: false }]
    const { user, posts, onDone } = setup({ scope: 'ANY', roleKey: null, reassignCandidates: [], memberList: list })
    expect(await screen.findByText('구현 · 프로젝트 구성원 누구나')).toBeInTheDocument()
    const ul = await screen.findByRole('list', { name: '프로젝트 구성원' })
    expect(within(ul).getByRole('checkbox', { name: '김' })).toBeChecked()
    expect(within(ul).getByRole('checkbox', { name: '개발봇' })).toBeInTheDocument()
    expect(within(ul).queryByRole('checkbox', { name: '퇴사' })).not.toBeInTheDocument()
    expect(within(ul).getByText('지금 담당')).toBeInTheDocument()
    await user.click(within(ul).getByRole('checkbox', { name: '김' }))
    await user.click(within(ul).getByRole('checkbox', { name: '개발봇' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [3] }]))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('anyScope_excludesUnassignableMember_keepsUnassignableCurrent_WP2698', async () => {
    // 개인 프로젝트의 지정 불가 AI(assignable=false, WP-2639)는 새로 고를 수 없어 빼고, 이미 담당이면 남겨 뺄 수 있게 한다.
    const list = [{ ...member(1, '김'), assignable: false }, member(2, '박'), { ...member(6, '남의비서', 'AGENT'), assignable: false }]
    const { user, posts } = setup({ scope: 'ANY', roleKey: null, reassignCandidates: [], memberList: list })
    const ul = await screen.findByRole('list', { name: '프로젝트 구성원' })
    expect(await within(ul).findByRole('checkbox', { name: '김' })).toBeChecked()
    expect(within(ul).getByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(within(ul).queryByRole('checkbox', { name: '남의비서' })).not.toBeInTheDocument()
    await user.click(within(ul).getByRole('checkbox', { name: '김' }))
    await user.click(within(ul).getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2] }]))
  })

  test('anyScope_inactiveCurrent_notListedNorSent_WP2698', async () => {
    // 지금 담당이 비활성이면 남기지 않는다 — 서버는 보낸 담당이 모두 활성 구성원이어야 받는다.
    const list = [{ ...member(1, '김'), active: false }, member(2, '박')]
    const { user, posts } = setup({ scope: 'ANY', roleKey: null, reassignCandidates: [], memberList: list })
    const ul = await screen.findByRole('list', { name: '프로젝트 구성원' })
    expect(await within(ul).findByRole('checkbox', { name: '박' })).toBeInTheDocument()
    expect(within(ul).queryByRole('checkbox', { name: '김' })).not.toBeInTheDocument()
    await user.click(within(ul).getByRole('checkbox', { name: '박' }))
    await user.click(screen.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(posts).toEqual([{ nodeKey: 'impl', expectedRevision: 4, assigneeIds: [2] }]))
  })

  test('anyScope_onlyCurrentMember_showsGuideAndSettingsLink_WP2698', async () => {
    setup({ scope: 'ANY', roleKey: null, reassignCandidates: [], memberList: [member(1, '김')] })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없습니다. 프로젝트에 구성원을 더해 주세요.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '프로젝트 설정' })).toHaveAttribute('href', '/projects/WP/settings')
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })
})
