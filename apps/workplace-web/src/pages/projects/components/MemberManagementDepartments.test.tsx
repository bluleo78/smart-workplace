// 팀 프로젝트 멤버의 조직도 부서(WP-1057) — 멤버 관리 섹션의 부서 행(「개발팀 · 12명 [조직]」, 역할은 멤버·보기 전용 선택(PATCH, 소유자 선택 없음),
// ▸ 로 하위 부서까지 구성원 펼치기, 확인 뒤 제거), 사람·조직 공통 선택 창으로 부서 추가(payload: 고른 역할이 보기 전용이면 VIEWER, 아니면 MEMBER)·사람 추가(고른 역할),
// 내 그룹은 구성원을 한 명씩 펼쳐 더하기, 실효 멤버 목록 중 부서로만 들어온 사람(direct=false)은 표에 사람 행으로 보이지 않기,
// 그리고 담당자 후보에는 부서로 들어온 사람도 들어가는지를 MSW 로 본다. 개인/팀 모드 분기는 MemberManagement.test.tsx 가 본다.
// 선택 창의 사람 이어 받기(WP-1225 — 목록 끝에 닿으면 다음 20명, 다 받으면 탭 수가 정확한 수)도 여기서 본다. 실제 스크롤로 끝에 닿는 것은
// E2E(e2e/pages/projects/member-picker-scroll.spec.ts, @layout)가 맡는다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { createGate, expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { controlIntersection } from '@/test/kits/layout'
import { server } from '@/test/msw/server'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { MemberGroupViewerImpact, MemberResponse, ProjectMemberGroup } from '@/types/project'
import type { UserGroupDetail, UserGroupMemberHit, UserGroupNode, UserGroupTree } from '@/types/userGroup'

import { createMember } from '../../../../e2e/factories/auth.factory'
import { AssigneePickerPopover } from './AssigneePickerPopover'
import { MemberManagement } from './MemberManagement'

const KEY = 'WP'
const API = `/api/v1/projects/${KEY}`

function groupNode(id: number, name: string, children: UserGroupNode[] = [], visibility: UserGroupNode['visibility'] = 'SHARED'): UserGroupNode {
  return { id, code: null, name, parentId: null, ownerId: null, visibility, sortOrder: 0, children }
}

/** 조직도 — 개발팀(10) 아래 백엔드(12), 디자인팀(20). 내 그룹 개발 스터디(30). */
const TREE: UserGroupTree = {
  shared: [groupNode(10, '개발팀', [groupNode(12, '백엔드')]), groupNode(20, '디자인팀'), groupNode(21, '기획부')],
  personal: [groupNode(30, '개발 스터디', [], 'PERSONAL')],
}

const hit = (targetId: number, name: string, groupId: number, groupPath: string[]): UserGroupMemberHit => ({
  targetType: 'MEMBER', targetId, name, email: null, title: null, organization: null, groupId, groupPath,
})

/** 하위 조직 포함 구성원 — 개발팀은 직속 한지수(7)와 백엔드 이민호(9). */
const SUBTREE: Record<number, UserGroupMemberHit[]> = {
  10: [hit(7, '한지수', 10, []), hit(9, '이민호', 12, ['개발팀', '백엔드'])],
}

/** 내 그룹 개발 스터디(30) — 나(1, 이미 직접 멤버)와 최유진(8), 서도윤(11). */
const STUDY: UserGroupDetail = {
  id: 30, code: null, name: '개발 스터디', parentId: null, ownerId: 1, visibility: 'PERSONAL', sortOrder: 0,
  members: [1, 8, 11].map((id) => ({ targetType: 'MEMBER' as const, targetId: id, name: `사용자${id}`, email: null, title: null, organization: null })),
}

const member = (userId: number, name: string, role: MemberResponse['role'], direct: boolean): MemberResponse => ({
  userId, username: `u${userId}`, name, kind: 'HUMAN', role, createdAt: null, active: true, direct,
})

/** POST 응답에 실을 추가된 사람 이름 — 조사 판정(WP-2670)이 받침 없는·영문 이름을 보게 테스트가 바꿔 넣는다(없으면 「사용자N」). */
const addedNames: Record<number, string> = {}

const DEV: ProjectMemberGroup = { groupId: 10, name: '개발팀', role: 'MEMBER', memberCount: 12 }

/**
 * 나(1, 소유자)·김하나(2, 직접 멤버), 부서로만 들어온 한지수(7, direct=false)가 실효 멤버인 팀 프로젝트의 멤버 섹션을 띄운다.
 * 받은 쓰기 요청을 모으고, 쓰면 서버 상태를 바꿔 다시 받은 목록이 반영되게 한다.
 */
function openSection(
  initialGroups: ProjectMemberGroup[] = [],
  canManage = true,
  openProject = false,
  /** 구성원 디렉터리(/members) 응답을 바꿀 때 — 이어 받기 판정(WP-1225)이 페이지별 응답을 준다. */
  directory?: Parameters<typeof http.get>[1],
  /** 조직 보기 전용 영향(WP-3225) — null 이면 조회 실패. */
  impact: MemberGroupViewerImpact | null = { affected: 3, unchanged: 2, openAssignedIssues: 4, more: false },
) {
  let groups = [...initialGroups]
  let members: MemberResponse[] = [
    member(1, '나', 'OWNER', true),
    member(2, '김하나', 'MEMBER', true),
    ...(initialGroups.length > 0 ? [member(7, '한지수', 'MEMBER', false)] : []),
  ]
  const writes: { method: string; path: string; body?: unknown }[] = []
  const view = renderScreen(<MemberManagement data-help="project-settings.members" projectKey={KEY} canManage={canManage} openProject={openProject} />, {
    path: `/projects/${KEY}/settings`,
    handlers: [
      http.get(`${API}/members`, () => HttpResponse.json(members)),
      http.post(`${API}/members`, async ({ request }) => {
        const body = (await request.json()) as { userId: number; role: MemberResponse['role'] }
        writes.push({ method: 'POST', path: 'members', body })
        const added = member(body.userId, addedNames[body.userId] ?? `사용자${body.userId}`, body.role, true)
        members = [...members, added]
        return HttpResponse.json(added, { status: 201 })
      }),
      // 멤버 제거 확인창이 담당 이슈 수를 조회한다 — 이 파일의 조사 시험(WP-2670)이 확인창을 연다.
      http.get(`${API}/members/:userId/assigned-issue-count`, () => HttpResponse.json({ count: 0 })),
      http.get(`${API}/member-groups`, () => HttpResponse.json(groups)),
      http.post(`${API}/member-groups`, async ({ request }) => {
        const body = (await request.json()) as { groupId: number; role: string }
        writes.push({ method: 'POST', path: 'member-groups', body })
        const added: ProjectMemberGroup = { groupId: body.groupId, name: body.groupId === 20 ? '디자인팀' : `조직${body.groupId}`, role: body.role as ProjectMemberGroup['role'], memberCount: 4 }
        groups = [...groups, added]
        return HttpResponse.json(added, { status: 201 })
      }),
      // 조직 보기 전용 확인창의 영향 조회(WP-3225) — impact 가 null 이면 실패(500)로 답한다.
      http.get(`${API}/member-groups/:groupId/viewer-impact`, () =>
        impact ? HttpResponse.json(impact) : HttpResponse.json({ message: 'fail' }, { status: 500 })),
      http.patch(`${API}/member-groups/:groupId`, async ({ request, params }) => {
        const body = (await request.json()) as { role: ProjectMemberGroup['role'] }
        writes.push({ method: 'PATCH', path: `member-groups/${params.groupId}`, body })
        groups = groups.map((g) => (g.groupId === Number(params.groupId) ? { ...g, role: body.role } : g))
        return HttpResponse.json(groups.find((g) => g.groupId === Number(params.groupId)))
      }),
      http.delete(`${API}/member-groups/:groupId`, ({ params }) => {
        writes.push({ method: 'DELETE', path: `member-groups/${params.groupId}` })
        groups = groups.filter((g) => g.groupId !== Number(params.groupId))
        // 부서로만 들어와 있던 사람은 실효 멤버에서도 빠진다.
        members = members.filter((m) => m.direct !== false)
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/members', directory ?? (() => {
        const content = [
          createMember({ userId: 2, username: 'hana', name: '김하나' }),
          createMember({ userId: 8, username: 'yujin', name: '최유진', department: '디자인팀' }),
          createMember({ userId: 50, username: 'ai-dev', name: 'AI 개발자1', kind: 'AGENT' }),
        ]
        return HttpResponse.json({ content, page: 0, size: 20, totalElements: content.length, totalPages: 1 })
      })),
      http.get('/api/v1/user-groups', () => HttpResponse.json(TREE)),
      http.get('/api/v1/user-groups/:id/members/search', ({ params }) => HttpResponse.json(SUBTREE[Number(params.id)] ?? [])),
      http.get('/api/v1/user-groups/:id', () => HttpResponse.json(STUDY)),
    ],
  })
  return { ...view, writes }
}

/** 멤버 추가 창을 열고 검색창을 돌려준다. */
async function openPicker(user: ScreenUser) {
  await user.click(await screen.findByTestId('member-add-trigger'))
  return screen.findByRole('combobox', { name: '이름·부서·그룹으로 검색' })
}

describe('프로젝트 멤버 — 조직도 부서(WP-1057)', () => {
  test('부서 행은 「이름 · N명 [조직]」과 역할 「멤버」 글자로만 보이고(소유자 선택 없음), 부서로만 들어온 사람은 사람 행으로 보이지 않는다', async () => {
    openSection([DEV])
    const row = await screen.findByTestId('member-group-row-10')
    expect(row).toHaveTextContent('개발팀')
    expect(row).toHaveTextContent('· 12명')
    expect(row).toHaveTextContent('조직')
    // 관리 권한이 있으면 멤버·보기 전용만 고르는 Select — 소유자를 고를 길이 없다(WP-3225).
    expect(within(row).getByTestId('member-group-role-10')).toHaveTextContent('멤버')
    expect(within(row).getByRole('combobox', { name: '개발팀 역할' })).toBe(within(row).getByTestId('member-group-role-10'))
    expect(within(row).queryByText('소유자')).not.toBeInTheDocument()
    // 사람 행은 직접 멤버만 — 역할 선택이 있다. 부서로만 들어온 한지수(7)는 사람 행이 없다.
    expect(await screen.findByRole('combobox', { name: '김하나 역할' })).toBeInTheDocument()
    expect(screen.queryByTestId('member-remove-7')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '한지수 역할' })).not.toBeInTheDocument()
  })

  test('관리 권한이 없으면 조직 역할은 글자(멤버·보기 전용)로만 보인다', async () => {
    openSection([DEV, { ...DEV, groupId: 20, name: '디자인팀', role: 'VIEWER' }], false)
    const row = await screen.findByTestId('member-group-row-10')
    expect(within(row).queryByRole('combobox')).not.toBeInTheDocument()
    expect(within(row).getByTestId('member-group-role-10')).toHaveTextContent('멤버')
    expect(screen.getByTestId('member-group-role-20')).toHaveTextContent('보기 전용')
  })

  test('추가 역할을 보기 전용으로 두고 조직을 고르면 role VIEWER 로 POST 하고 보기 전용 토스트가 뜬다', async () => {
    const { user, writes } = openSection()
    await user.click(await screen.findByLabelText('역할'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    await openPicker(user)
    await user.click(await screen.findByTestId('project-member-picker-department-20'))
    await waitFor(() => expect(writes).toEqual([{ method: 'POST', path: 'member-groups', body: { groupId: 20, role: 'VIEWER' } }]))
    expect(await screen.findByText('조직 디자인팀을 보기 전용으로 추가했습니다')).toBeInTheDocument()
  })

  test('조직 행에서 보기 전용을 고르면 영향 확인창이 뜨고 「바꾸기」를 눌러야 PATCH 가 나간다', async () => {
    const { user, writes } = openSection([DEV])
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('조직을 보기 전용으로 바꾸기')).toBeInTheDocument()
    expect(await within(dialog).findByText('조직 개발팀(하위 조직 포함) 사람 3명은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.')).toBeInTheDocument()
    expect(within(dialog).getByText('직접 멤버이거나 다른 조직으로 멤버인 2명은 그대로 멤버입니다.')).toBeInTheDocument()
    expect(within(dialog).getByText('지금 담당 중인 열린 이슈 4개는 담당이 그대로 남습니다.')).toBeInTheDocument()
    expect(writes).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(writes).toEqual([{ method: 'PATCH', path: 'member-groups/10', body: { role: 'VIEWER' } }]))
    await waitFor(() => expect(screen.getByTestId('member-group-role-10')).toHaveTextContent('보기 전용'))
  })

  test('같은 조직의 확인창을 다시 열면 지난번 영향 수가 보이지 않고 새 수가 보인다', async () => {
    const { user } = openSection([DEV])
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    let dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText(/사람 3명은/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    // 응답을 바꾸고 같은 조직을 다시 연다 — 응답을 늦춰 로딩 중에 옛 수가 없는지 본다.
    server.use(
      http.get(`${API}/member-groups/:groupId/viewer-impact`, async () => {
        await new Promise((r) => setTimeout(r, 200))
        return HttpResponse.json({ affected: 7, unchanged: 0, openAssignedIssues: 0, more: false })
      }),
    )
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByText(/사람 3명은/)).not.toBeInTheDocument()
    expect(await within(dialog).findByText(/사람 7명은/)).toBeInTheDocument()
  })

  test('확인창에서 「취소」하면 PATCH 가 나가지 않는다', async () => {
    const { user, writes } = openSection([DEV])
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(writes).toEqual([])
    expect(screen.getByTestId('member-group-role-10')).toHaveTextContent('멤버')
  })

  test('열린 담당 이슈가 50개를 넘으면 「50개 넘게」로 알린다', async () => {
    const { user } = openSection([DEV], true, false, undefined, { affected: 1, unchanged: 0, openAssignedIssues: 50, more: true })
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    expect(await screen.findByText('지금 담당 중인 열린 이슈 50개 넘게는 담당이 그대로 남습니다.')).toBeInTheDocument()
  })

  test('새로 보기 전용이 되는 사람이 없으면 그대로라는 문구를 보인다', async () => {
    const { user } = openSection([DEV], true, false, undefined, { affected: 0, unchanged: 5, openAssignedIssues: 0, more: false })
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    expect(await screen.findByText('조직 개발팀은 보기 전용이 되지만 지금 구성원은 모두 직접 멤버이거나 다른 조직으로 멤버라 그대로입니다.')).toBeInTheDocument()
  })

  test('영향 조회가 실패하면 수 없는 문구로 확인창이 열린다', async () => {
    const { user } = openSection([DEV], true, false, undefined, null)
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText('조직 개발팀(하위 조직 포함) 사람은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '바꾸기' })).toBeEnabled()
  })

  test('보기 전용 조직을 멤버로 바꿀 때는 확인창 없이 PATCH role MEMBER', async () => {
    const { user, writes } = openSection([{ ...DEV, role: 'VIEWER' }])
    await user.click(await screen.findByTestId('member-group-role-10'))
    await user.click(await screen.findByRole('option', { name: '멤버' }))
    await waitFor(() => expect(writes).toEqual([{ method: 'PATCH', path: 'member-groups/10', body: { role: 'MEMBER' } }]))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('부서 행 ▸ 는 하위 부서까지 지금 구성원을 펼치고 다시 누르면 접는다', async () => {
    const { user } = openSection([DEV])
    const toggle = await screen.findByTestId('member-group-toggle-10')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    const list = await screen.findByTestId('member-group-members-10')
    expect(await within(list).findByText('한지수')).toBeInTheDocument()
    expect(within(list).getByText('이민호').closest('li')).toHaveTextContent('백엔드')
    await user.click(toggle)
    await waitFor(() => expect(screen.queryByTestId('member-group-members-10')).not.toBeInTheDocument())
  })

  test('조직을 고르면 고른 역할(소유자)과 무관하게 부서를 멤버(MEMBER)로 POST 하고, 부서 행이 보이며 선택 창에서는 「이미 추가됨」이 된다', async () => {
    const { user, writes } = openSection()
    // 사람 역할을 소유자로 골라 둬도 조직에는 소유자를 주지 않는다.
    await user.click(await screen.findByLabelText('역할'))
    await user.click(await screen.findByRole('option', { name: '소유자' }))
    await openPicker(user)
    await user.click(await screen.findByTestId('project-member-picker-department-20'))
    await waitFor(() => expect(writes).toEqual([{ method: 'POST', path: 'member-groups', body: { groupId: 20, role: 'MEMBER' } }]))
    expect(await screen.findByTestId('member-group-row-20')).toHaveTextContent('디자인팀')
    await waitFor(() => expect(screen.getByTestId('project-member-picker-department-20')).toHaveAttribute('aria-disabled', 'true'))
  })

  test('사람을 고르면 고른 역할로 멤버 POST 하고, 사람 후보에는 AI 에이전트도 있다', async () => {
    const { user, writes } = openSection()
    await openPicker(user)
    expect(await screen.findByTestId('project-member-picker-person-50')).toHaveTextContent('에이전트')
    // 이미 직접 멤버인 김하나는 고를 수 없다.
    expect(screen.getByTestId('project-member-picker-person-2')).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByTestId('project-member-picker-person-8'))
    await waitFor(() => expect(writes).toEqual([{ method: 'POST', path: 'members', body: { userId: 8, role: 'MEMBER' } }]))
  })

  test('내 그룹을 고르면 그룹 행을 두지 않고 구성원을 한 명씩(이미 멤버인 나는 빼고) 멤버 POST 한다', async () => {
    const { user, writes } = openSection()
    await openPicker(user)
    await user.click(await screen.findByTestId('project-member-picker-personal-group-30'))
    await waitFor(() =>
      expect(writes).toEqual([
        { method: 'POST', path: 'members', body: { userId: 8, role: 'MEMBER' } },
        { method: 'POST', path: 'members', body: { userId: 11, role: 'MEMBER' } },
      ]),
    )
    expect(writes.some((w) => w.path === 'member-groups')).toBe(false)
    expect(await screen.findByText('개발 스터디에서 2명 추가 (이미 있는 1명 제외)')).toBeInTheDocument()
  })

  // WP-2670: 이름 받침에 맞는 조사 — 받침 없음 「를」·있음 「을」·한글이 아니면 「을(를)」.
  test('사람 추가 토스트는 이름 받침에 맞는 조사를 붙인다 — 김철수를·박민준을·Bob을(를)', async () => {
    addedNames[8] = '김철수'
    addedNames[11] = '박민준'
    addedNames[12] = 'Bob'
    const { user } = openSection([], true, false, () => {
      const content = [
        createMember({ userId: 8, username: 'a', name: '김철수' }),
        createMember({ userId: 11, username: 'b', name: '박민준' }),
        createMember({ userId: 12, username: 'c', name: 'Bob' }),
      ]
      return HttpResponse.json({ content, page: 0, size: 20, totalElements: 3, totalPages: 1 })
    })
    await openPicker(user)
    await user.click(await screen.findByTestId('project-member-picker-person-8'))
    expect(await screen.findByText('김철수를 추가했습니다')).toBeInTheDocument()
    await user.click(await screen.findByTestId('project-member-picker-person-11'))
    expect(await screen.findByText('박민준을 추가했습니다')).toBeInTheDocument()
    await user.click(await screen.findByTestId('project-member-picker-person-12'))
    expect(await screen.findByText('Bob을(를) 추가했습니다')).toBeInTheDocument()
    for (const id of [8, 11, 12]) delete addedNames[id]
  })

  test('조직 추가 토스트·조직 제거 확인창·멤버 제거 확인창이 이름 받침에 맞는 조사를 붙인다(WP-2670)', async () => {
    const { user } = openSection([DEV])
    await openPicker(user)
    await user.click(await screen.findByTestId('project-member-picker-department-21'))
    expect(await screen.findByText('조직 기획부를 멤버로 추가했습니다')).toBeInTheDocument()
    await user.click(await screen.findByTestId('project-member-picker-department-20'))
    expect(await screen.findByText('조직 디자인팀을 멤버로 추가했습니다')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    // 멤버 제거 확인창 — 김하나(받침 없음)
    await user.click(await screen.findByTestId('member-remove-2'))
    expect(await screen.findByText(/김하나를 프로젝트에서 제거하시겠습니까\?/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '취소' }))
    // 조직 제거 확인창 — 개발팀(받침 있음)
    await user.click(await screen.findByTestId('member-group-remove-10'))
    expect(await screen.findByText(/조직 개발팀을 제거할까요\?/)).toBeInTheDocument()
  })

  test('부서 제거는 확인 뒤에만 DELETE 하고 목록에서 빠진다', async () => {
    const { user, writes } = openSection([DEV])
    await user.click(await screen.findByTestId('member-group-remove-10'))
    expect(await screen.findByText(/조직 개발팀을 제거할까요\?/)).toBeInTheDocument()
    expect(writes).toHaveLength(0)
    await user.click(screen.getByTestId('member-group-remove-confirm'))
    await waitFor(() => expect(writes).toEqual([{ method: 'DELETE', path: 'member-groups/10' }]))
    await waitFor(() => expect(screen.queryByTestId('member-group-row-10')).not.toBeInTheDocument())
  })

  test('조직 제거 확인 문구 — 팀 프로젝트는 더는 볼 수 없다고, 공개 프로젝트는 멤버·담당에서만 빠지고 계속 볼 수 있다고 알린다(WP-1128)', async () => {
    const team = openSection([DEV])
    await team.user.click(await screen.findByTestId('member-group-remove-10'))
    expect(await screen.findByText(/이 프로젝트를 더는 볼 수 없고/)).toBeInTheDocument()
    team.unmount()

    const open = openSection([DEV], true, true)
    await open.user.click(await screen.findByTestId('member-group-remove-10'))
    const text = await screen.findByText(/공개 프로젝트라 프로젝트는 계속 볼 수 있어요/)
    expect(text).toHaveTextContent('멤버에서 빠지고, 맡은 이슈의 담당자에서도 빠져요')
    expect(screen.queryByText(/더는 볼 수 없/)).not.toBeInTheDocument()
  })

  test('관리 권한이 없으면 부서 행은 보이되 제거·추가 버튼이 없다', async () => {
    openSection([DEV], false)
    expect(await screen.findByTestId('member-group-row-10')).toBeInTheDocument()
    expect(screen.queryByTestId('member-group-remove-10')).not.toBeInTheDocument()
    expect(screen.queryByTestId('member-add-trigger')).not.toBeInTheDocument()
  })

  test('담당자 후보에는 부서로 들어온 사람(direct=false)도 직접 멤버처럼 들어간다', async () => {
    const { user } = renderScreen(<AssigneePickerPopover projectKey={KEY} issueNumber={1} current={[]} />, {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(`${API}/members`, () =>
          HttpResponse.json([member(1, '나', 'OWNER', true), member(7, '한지수', 'MEMBER', false)]),
        ),
      ],
    })
    await user.click(await screen.findByTestId('assignee-picker-trigger'))
    expect(await screen.findByTestId('assignee-option-7')).toHaveTextContent('한지수')
    expect(screen.getByTestId('assignee-option-1')).toBeInTheDocument()
  })

  test('빈 상태 「멤버가 없습니다」는 조직 목록을 받은 뒤에만 — 받는 중·실패면 보이지 않고, 실패는 따로 알린다', async () => {
    // 직접 멤버가 없고 부서로만 들어온 사람만 있는 프로젝트 — 조직 목록이 응답하기 전·실패하면 비어 보이면 안 된다.
    let respond: 'pending' | 'error' | 'empty' = 'pending'
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    renderScreen(<MemberManagement data-help="project-settings.members" projectKey={KEY} />, {
      path: `/projects/${KEY}/settings`,
      handlers: [
        http.get(`${API}/members`, () => HttpResponse.json([member(7, '한지수', 'MEMBER', false)])),
        http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
        http.get(`${API}/member-groups`, async () => {
          if (respond === 'pending') await gate
          if (respond === 'error') return HttpResponse.json({ message: 'boom' }, { status: 500 })
          return HttpResponse.json([])
        }),
      ],
    })
    // 멤버 표는 그려졌지만 조직 목록은 아직 — 빈 상태가 없다.
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByText('멤버가 없습니다')).not.toBeInTheDocument()
    // 실패하면 빈 상태 대신 실패 안내.
    respond = 'error'
    release()
    expect(await screen.findByTestId('member-groups-error', {}, { timeout: 5000 })).toHaveTextContent('조직 멤버를 불러오지 못했습니다')
    expect(screen.queryByText('멤버가 없습니다')).not.toBeInTheDocument()
  })

  test('빈 상태 「멤버가 없습니다」는 직접 멤버도 조직도 없다고 받은 뒤에 보인다', async () => {
    renderScreen(<MemberManagement data-help="project-settings.members" projectKey={KEY} />, {
      path: `/projects/${KEY}/settings`,
      handlers: [
        http.get(`${API}/members`, () => HttpResponse.json([])),
        http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
        http.get(`${API}/member-groups`, () => HttpResponse.json([])),
      ],
    })
    expect(await screen.findByText('멤버가 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('member-groups-error')).not.toBeInTheDocument()
  })
})

describe('프로젝트 멤버 추가 창 — 사람 이어 받기(WP-1225)', () => {
  /** 페이지별 디렉터리 응답 — 받은 요청의 page·size·kind·search 를 모은다. */
  function pagedDirectory(pages: ReturnType<typeof createMember>[][], totalElements: number) {
    const requests: { page: string | null; size: string | null; kind: string | null; search: string | null }[] = []
    const handler: Parameters<typeof http.get>[1] = ({ request }) => {
      const sp = new URL(request.url).searchParams
      requests.push({ page: sp.get('page'), size: sp.get('size'), kind: sp.get('kind'), search: sp.get('search') })
      const n = Number(sp.get('page') ?? 0)
      return HttpResponse.json({ content: pages[n] ?? [], page: n, size: 20, totalElements, totalPages: pages.length })
    }
    return { handler, requests }
  }

  const people = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => createMember({ userId: from + i, username: `p${from + i}`, name: `구성원${from + i}` }))

  test('검색어 없이 사람 목록 끝에 닿으면 다음 20명을 받아 이어 붙이고, 다 받으면 탭 수가 「N+」에서 정확한 수가 된다', async () => {
    const io = controlIntersection()
    // 첫 페이지: 이미 멤버인 김하나(2) + 19명. 둘째 페이지: 2명 + AI 개발자7(에이전트) — 예전엔 둘째 페이지를 받을 길이 없었다.
    const { handler, requests } = pagedDirectory(
      [
        [createMember({ userId: 2, username: 'hana', name: '김하나' }), ...people(100, 19)],
        [...people(119, 2), createMember({ userId: 200, username: 'ai-dev7', name: 'AI 개발자7', kind: 'AGENT' })],
      ],
      23,
    )
    const { user } = openSection([], true, false, handler)
    await openPicker(user)
    expect(await screen.findByTestId('project-member-picker-person-100')).toBeInTheDocument()
    // 아직 더 있다 — 받은 수(20)에 「+」.
    expect(screen.getByTestId('project-member-picker-tab-people')).toHaveTextContent('사람20+')
    expect(screen.queryByTestId('project-member-picker-person-200')).not.toBeInTheDocument()
    // 이미 추가된 김하나는 서버 순서 그 자리(첫 줄)에 비활성으로 — 숨기지 않아 탭 수(20+)와 보이는 줄 수가 같다.
    const firstRows = within(screen.getByTestId('project-member-picker-people')).getAllByRole('option')
    expect(firstRows).toHaveLength(20)
    expect(firstRows[0]).toHaveAttribute('data-testid', 'project-member-picker-person-2')
    expect(firstRows[0]).toHaveAttribute('aria-disabled', 'true')
    expect(firstRows[0]).toHaveTextContent('(이미 추가됨)')
    expect(requests).toEqual([{ page: '0', size: '20', kind: 'ALL', search: '' }])

    expect(await io.setUntil(() => screen.getByTestId('project-member-picker-person-200'))).toHaveTextContent('AI 개발자7')
    expect(requests.at(-1)).toEqual({ page: '1', size: '20', kind: 'ALL', search: '' })
    // 다 받았다 — 정확한 수, 더 받을 sentinel 은 없다.
    await waitFor(() => expect(screen.getByTestId('project-member-picker-tab-people')).toHaveTextContent(/^사람23$/))
    expect(screen.queryByTestId('project-member-picker-people-more')).not.toBeInTheDocument()
    // 이어 받은 사람은 아래에 붙고, 김하나는 그대로 첫 줄 비활성(뒤로 옮기지 않는다).
    const rows = within(screen.getByTestId('project-member-picker-people')).getAllByRole('option')
    expect(rows).toHaveLength(23)
    expect(rows[0]).toHaveAttribute('data-testid', 'project-member-picker-person-2')
    expect(rows[0]).toHaveAttribute('aria-disabled', 'true')
    expect(rows.at(-1)).toHaveAttribute('data-testid', 'project-member-picker-person-200')
  })

  test('받은 사람이 모두 이미 추가된 사람이면 비활성 줄로 보이고, 끝 sentinel 로 다음 페이지를 이어 받는다', async () => {
    const io = controlIntersection()
    const { handler, requests } = pagedDirectory(
      [[createMember({ userId: 2, username: 'hana', name: '김하나' })], [createMember({ userId: 8, username: 'yujin', name: '최유진' })]],
      2,
    )
    const { user } = openSection([], true, false, handler)
    await openPicker(user)
    // 이미 추가된 김하나는 숨지 않고 비활성 줄로, 그 아래 이어 받을 자리가 있다.
    expect(await screen.findByTestId('project-member-picker-person-2')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('project-member-picker-people-more')).toBeInTheDocument()
    expect(screen.queryByText('결과가 없습니다')).not.toBeInTheDocument()
    expect(await io.setUntil(() => screen.getByTestId('project-member-picker-person-8'))).toHaveAttribute('aria-disabled', 'false')
    expect(requests.map((r) => r.page)).toEqual(['0', '1'])
    await waitFor(() => expect(screen.getByTestId('project-member-picker-tab-people')).toHaveTextContent(/^사람2$/))
  })

  test('창이 닫혀 있으면 사람 목록을 받지 않고, 끝까지 받은 뒤 닫았다 다시 열면 첫 페이지만 다시 받는다', async () => {
    const io = controlIntersection()
    const { handler, requests } = pagedDirectory([people(100, 20), people(120, 2)], 22)
    const { user } = openSection([], true, false, handler)
    // 닫힌 창은 조회하지 않는다 — 닫혀도 마운트된 창이 받아 둔 페이지를 모두 다시 받지 않게.
    await screen.findByTestId('member-add-trigger')
    expect(requests).toEqual([])
    await openPicker(user)
    await screen.findByTestId('project-member-picker-person-100')
    await io.setUntil(() => screen.getByTestId('project-member-picker-person-121'))
    expect(requests.map((r) => r.page)).toEqual(['0', '1'])
    // 닫으면 받아 둔 페이지를 첫 페이지만 남긴다 — 다시 열어도 둘째 페이지까지 차례로 다시 받지 않고, 이어 받을 자리가 다시 생긴다.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '이름·부서·그룹으로 검색' })).not.toBeInTheDocument())
    await openPicker(user)
    expect(await screen.findByTestId('project-member-picker-people-more')).toBeInTheDocument()
    expect(screen.queryByTestId('project-member-picker-person-121')).not.toBeInTheDocument()
    expect(requests.map((r) => r.page).filter((p) => p === '1')).toHaveLength(1)
  })
})

describe('프로젝트 멤버 — 확인 창이 닫히는 동안의 문구(WP-3479)', () => {
  /** 섹션을 띄우고 사람 제거·보기 전용의 영향 조회와 쓰기 요청을 센다. */
  function openWithImpact() {
    const view = openSection([DEV])
    let impactReads = 0
    const personWrites: unknown[] = []
    server.use(
      http.get(`${API}/members/:userId/assigned-issue-count`, () => {
        impactReads += 1
        return HttpResponse.json({ count: 2 })
      }),
      http.get(`${API}/issues`, () => {
        impactReads += 1
        return HttpResponse.json({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], nextCursor: null, hasMore: false })
      }),
      http.delete(`${API}/members/:userId`, ({ params }) => {
        personWrites.push({ method: 'DELETE', path: `members/${params.userId}` })
        return new HttpResponse(null, { status: 204 })
      }),
      http.patch(`${API}/members/:userId`, async ({ request, params }) => {
        personWrites.push({ method: 'PATCH', path: `members/${params.userId}`, body: await request.json() })
        return new HttpResponse(null, { status: 204 })
      }),
    )
    return { ...view, allWrites: () => [...view.writes, ...personWrites], impactReads: () => impactReads }
  }

  const CASES: {
    label: string
    open: (user: ScreenUser) => Promise<void>
    /** 영향 조회가 있는 창의 안내 문구 — 뜬 뒤에 닫는다. */
    impact?: string
    texts: string[]
    confirm: string
    write: unknown
  }[] = [
    {
      label: '멤버 제거',
      open: async (user) => user.click(await screen.findByTestId('member-remove-2')),
      impact: '담당 중인 이슈 2개에서 담당자가 해제됩니다.',
      texts: ['김하나를 프로젝트에서 제거하시겠습니까? 이 작업은 되돌릴 수 없습니다.'],
      confirm: '제거',
      write: { method: 'DELETE', path: 'members/2' },
    },
    {
      label: '보기 전용',
      open: async (user) => {
        await user.click(await screen.findByRole('combobox', { name: '김하나 역할' }))
        await user.click(await screen.findByRole('option', { name: '보기 전용' }))
      },
      impact: '지금 담당 중인 열린 이슈 3개는 담당이 그대로 남습니다.',
      texts: ['김하나님은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다.'],
      confirm: '바꾸기',
      write: { method: 'PATCH', path: 'members/2', body: { role: 'VIEWER' } },
    },
    {
      label: '조직 제거',
      open: async (user) => user.click(await screen.findByTestId('member-group-remove-10')),
      texts: ['이 프로젝트에서 조직 개발팀을 제거할까요?'],
      confirm: '제거',
      write: { method: 'DELETE', path: 'member-groups/10' },
    },
  ]

  /** 확인창을 열고(영향 안내까지 뜬 뒤) 돌려준다. */
  async function openDialog(user: ScreenUser, open: (u: ScreenUser) => Promise<void>, impact?: string) {
    await screen.findByTestId('member-group-row-10')
    await open(user)
    const dialog = await screen.findByRole('alertdialog')
    if (impact) await within(dialog).findByText(impact)
    // 역할 Select 팝업이 닫힘 애니메이션에 남지 않도록, 창이 뜬 뒤에 닫힘 유지를 건다.
    keepClosingDialogContent()
    return dialog
  }

  test.each(CASES)('$label — 취소하면 글·영향 안내가 그대로이고, 닫히는 창의 확인을 눌러도 요청이 없다', async ({ open, impact, texts, confirm }) => {
    const { user, allWrites, impactReads } = openWithImpact()
    const dialog = await openDialog(user, open, impact)
    const reads = impactReads()
    fireEvent.click(within(dialog).getByText('취소'))
    expectClosingWith(dialog, impact ? [...texts, impact] : texts)
    fireEvent.click(within(dialog).getByText(confirm, { selector: 'button' }))
    await settle()
    expect(allWrites()).toEqual([])
    // 닫힌 뒤에는 영향을 다시 조회하지 않는다.
    expect(impactReads()).toBe(reads)
    expectClosingWith(dialog, impact ? [...texts, impact] : texts)
  })

  test.each(CASES)('$label — 확인해서 닫아도 글이 그대로이고, 다시 눌러도 요청은 1번이다', async ({ open, impact, texts, confirm, write }) => {
    const { user, allWrites, impactReads } = openWithImpact()
    const dialog = await openDialog(user, open, impact)
    const reads = impactReads()
    fireEvent.click(within(dialog).getByText(confirm, { selector: 'button' }))
    expectClosingWith(dialog, impact ? [...texts, impact] : texts)
    await waitFor(() => expect(allWrites()).toEqual([write]))
    fireEvent.click(within(dialog).getByText(confirm, { selector: 'button' }))
    await settle()
    expect(allWrites()).toEqual([write])
    // 저장 뒤 목록 무효화에도 안내가 남고, 닫힌 창의 영향은 다시 조회하지 않는다.
    expectClosingWith(dialog, impact ? [...texts, impact] : texts)
    expect(impactReads()).toBe(reads)
  })
})

describe('프로젝트 멤버 — 확인 창의 늦은 응답·닫힌 뒤 누름(WP-3479 리뷰 후속)', () => {
  const OPS: ProjectMemberGroup = { groupId: 11, name: '운영팀', role: 'MEMBER', memberCount: 3 }

  test('조직 보기 전용 — 취소한 뒤 닫히는 창의 「바꾸기」는 보내지 않는다', async () => {
    const { user, writes } = openSection([DEV])
    await user.click(await screen.findByRole('combobox', { name: '개발팀 역할' }))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    await within(dialog).findByText(/사람 3명은/)
    keepClosingDialogContent()
    fireEvent.click(within(dialog).getByText('취소'))
    fireEvent.click(within(dialog).getByRole('button', { name: '바꾸기', hidden: true }))
    await settle()
    expect(writes).toEqual([])
  })

  test('조직 역할 — 다른 조직의 늦은 성공이 열려 있는 보기 전용 확인 창을 닫지 않는다', async () => {
    const { user } = openSection([{ ...DEV, role: 'VIEWER' }, OPS])
    const gate = createGate()
    let done = false
    server.use(
      http.patch(`${API}/member-groups/10`, async () => {
        await gate.opened
        done = true
        return HttpResponse.json(DEV)
      }),
    )
    await user.click(await screen.findByRole('combobox', { name: '개발팀 역할' }))
    await user.click(await screen.findByRole('option', { name: '멤버' }))
    await user.click(await screen.findByRole('combobox', { name: '운영팀 역할' }))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    await screen.findByRole('alertdialog')
    await gate.release()
    await waitFor(() => expect(done).toBe(true))
    await settle()
    expect(screen.getByRole('alertdialog')).toHaveTextContent('조직 운영팀')
  })

  const LATE = [
    {
      label: '멤버 제거',
      url: `${API}/members/2`,
      first: 'member-remove-2',
      second: 'member-remove-1',
      next: '나를 프로젝트에서',
    },
    {
      label: '조직 제거',
      url: `${API}/member-groups/10`,
      first: 'member-group-remove-10',
      second: 'member-group-remove-11',
      next: '조직 운영팀을 제거할까요?',
    },
  ]

  test.each(LATE)('$label — 앞 요청이 성공해도 그사이 연 다른 대상의 확인 창은 남는다', async ({ url, first, second, next }) => {
    const { user } = openSection([DEV, OPS])
    const gate = createGate()
    let done = false
    server.use(
      http.delete(url, async () => {
        await gate.opened
        done = true
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await user.click(await screen.findByTestId(first))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '제거' }))
    // 누르면 창이 바로 닫힌다 — 요청이 끝나기 전에 다음 대상의 창을 연다.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await user.click(screen.getByTestId(second))
    await gate.release()
    await waitFor(() => expect(done).toBe(true))
    await settle()
    expect(screen.getByRole('alertdialog')).toHaveTextContent(next)
  })

  const SLOW_IMPACT = [
    {
      label: '멤버 제거',
      url: `${API}/members/:userId/assigned-issue-count`,
      body: { count: 2 },
      open: async (user: ScreenUser) => user.click(await screen.findByTestId('member-remove-2')),
      absent: /담당 중인 이슈 2개/,
    },
    {
      label: '보기 전용',
      url: `${API}/issues`,
      body: { items: [{ id: 1 }], nextCursor: null, hasMore: false },
      open: async (user: ScreenUser) => {
        await user.click(await screen.findByRole('combobox', { name: '김하나 역할' }))
        await user.click(await screen.findByRole('option', { name: '보기 전용' }))
      },
      absent: /담당 중인 열린 이슈/,
    },
    {
      label: '조직 보기 전용',
      url: `${API}/member-groups/:groupId/viewer-impact`,
      body: { affected: 3, unchanged: 2, openAssignedIssues: 4, more: false },
      open: async (user: ScreenUser) => {
        await user.click(await screen.findByRole('combobox', { name: '개발팀 역할' }))
        await user.click(await screen.findByRole('option', { name: '보기 전용' }))
      },
      absent: /사람 3명은/,
    },
  ]

  test.each(SLOW_IMPACT)('$label — 영향 조회 전에 취소하면 닫히는 창에 안내가 새로 생기지 않는다', async ({ url, body, open, absent }) => {
    const { user } = openSection([DEV])
    const gate = createGate()
    let served = false
    server.use(
      http.get(url, async () => {
        await gate.opened
        served = true
        return HttpResponse.json(body)
      }),
    )
    await screen.findByTestId('member-group-row-10')
    await open(user)
    const dialog = await screen.findByRole('alertdialog')
    keepClosingDialogContent()
    fireEvent.click(within(dialog).getByText('취소'))
    await gate.release()
    await waitFor(() => expect(served).toBe(true))
    await settle()
    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(dialog).not.toHaveTextContent(absent)
  })
})
