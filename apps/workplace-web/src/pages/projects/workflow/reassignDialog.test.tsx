// 담당 바꾸기 창(WP-2242) — 후보(역할 구성원)·지금 담당 처음 체크·바꾸기 비활성·요청 본문·STALE·후보 없음 안내.
// WP-2698: 범위 ANY — 부제·프로젝트 구성원 후보(비활성·지정 불가 제외)·빈 안내와 프로젝트 설정 링크.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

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

function setup(opts: { memberList?: object[]; status?: number; body?: object; assignees?: typeof cur; roleUsernames?: string[]; viewStatus?: number; roleKey?: string | null; scope?: 'ROLE' | 'DIRECT' | 'ANY'; reassignCandidates?: { id: number; username: string; name: string; kind: 'HUMAN' | 'AGENT' }[] } = {}) {
  const posts: Record<string, unknown>[] = []
  const onDone = vi.fn()
  const m = opts.roleUsernames ? { ...model, roles: [{ key: 'dev', name: '개발자', memberUsernames: opts.roleUsernames }] } : model
  const r = renderScreen(
    <ReassignDialog open onOpenChange={() => {}} issueId={7} projectKey="WP" revision={4}
      scope={opts.scope ?? (opts.roleKey === null ? 'DIRECT' : 'ROLE')}
      node={{ key: 'impl', name: '구현', roleKey: opts.roleKey === undefined ? 'dev' : opts.roleKey }} model={m as never} currentAssignees={opts.assignees ?? cur} onDone={onDone} />,
    {
      handlers: [
        // 서버 view — reassignCandidates 가 없으면 옛 응답(폴백), 있으면 LIVE 후보(WP-2691)
        http.get(`${API}/issues/7/workflow`, () =>
          opts.viewStatus ? HttpResponse.json({ message: 'x' }, { status: opts.viewStatus }) : HttpResponse.json({ runId: 1, revision: 4, currentNode: { key: 'impl', type: 'human_task', assignees: cur, ...(opts.reassignCandidates ? { reassignCandidates: opts.reassignCandidates } : {}) } })),
        http.get(`${API}/projects/WP/members`, () => HttpResponse.json(opts.memberList ?? members)),
        http.post(`${API}/issues/7/workflow/reassign`, async ({ request }) => {
          posts.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(opts.body ?? {}, { status: opts.status ?? 200 })
        }),
      ],
    },
  )
  return { ...r, posts, onDone }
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
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).toBeInTheDocument()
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
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 이 노드의 직접 지정에 사람을 더해 주세요.')).toBeInTheDocument()
    expect(screen.queryByText('바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).not.toBeInTheDocument()
  })

  test('liveCandidatesOnlyCurrent_showsGuide', async () => {
    setup({ reassignCandidates: cur })
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.')).toBeInTheDocument()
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

  test('loading_noGuideYet', async () => {
    setup({ roleUsernames: ['김'] })
    // 첫 그림(view 로딩 중)에는 안내 문구가 없다.
    expect(screen.queryByText(/바꿀 수 있는 다른 구성원이 없어요/)).not.toBeInTheDocument()
    expect(await screen.findByText(/바꿀 수 있는 다른 구성원이 없어요/)).toBeInTheDocument()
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
    expect(await screen.findByText('바꿀 수 있는 다른 구성원이 없어요. 프로젝트에 구성원을 더해 주세요.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '프로젝트 설정' })).toHaveAttribute('href', '/projects/WP/settings')
    expect(screen.getByRole('button', { name: '바꾸기' })).toBeDisabled()
  })
})
