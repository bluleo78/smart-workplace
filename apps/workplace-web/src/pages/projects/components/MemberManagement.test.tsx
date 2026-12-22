// MemberManagement 모드 분기 — 개인 프로젝트(agentOnly)는 「AI 어시스턴트」 섹션·추가 버튼·역할 선택 없음(추가·멤버 행 모두),
// 팀 프로젝트는 「멤버」 섹션·「멤버 추가」·역할 선택(#418). 설정 페이지 배선과 POST payload 는
// E2E(project-members @smoke)가 맡는다(WP-413).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { useUserSearchInfinite } from '@/hooks/queries/useUserSearch'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { MemberManagement } from './MemberManagement'

// 테스트마다 바꿔 넣는 멤버 목록 — vi.mock 팩토리가 끌어올려지므로 hoisted 로 공유한다.
const membersState = vi.hoisted(() => ({ data: [] as unknown[] }))
// 역할 변경·멤버 추가 mutation 과 사람 검색 훅 호출 — PATCH 본문(WP-3066)·고르기 창의 AI 포함 여부를 본다.
const spies = vi.hoisted(() => ({ mutateAsync: vi.fn(), searchInfinite: vi.fn() }))

vi.mock('@/hooks/queries/useProjectMembers', () => {
  const mutation = { mutateAsync: spies.mutateAsync }
  return {
    useProjectMembers: () => ({ isLoading: false, data: membersState.data }),
    useAddMember: () => mutation,
    useUpdateMemberRole: () => mutation,
    useRemoveMember: () => mutation,
    // 멤버 부서(WP-1057) — 이 파일은 모드 분기만 보므로 부서는 없다. 부서 행은 MemberManagementDepartments.test.tsx 가 본다.
    useProjectMemberGroups: () => ({ isLoading: false, data: [] }),
    useAddMemberGroup: () => mutation,
    useRemoveMemberGroup: () => mutation,
    useUpdateProjectMemberGroupRole: () => mutation,
  }
})
// picker 는 닫힌 상태라 조회하지 않지만, 훅 자체는 렌더마다 불리므로 빈 결과로 끊는다.
// 이어 받기 훅 stub — satisfies 로 실제 반환 모양과 어긋나면(필드 이름 변경 등) 타입 검사에서 걸리게 한다.
// trimPickerPages 는 한 번만 만들어 창 닫힘 effect 가 렌더마다 다시 돌지 않게 한다.
vi.mock('@/hooks/queries/useUserSearch', () => {
  const infinite = {
    isLoading: false,
    isError: false,
    data: undefined,
    candidates: [],
    hasNextPage: false,
    trimPickerPages: () => {},
  } satisfies Partial<ReturnType<typeof useUserSearchInfinite>>
  return {
    useUserSearch: () => ({ isLoading: false, isError: false, data: { content: [] } }),
    useUserSearchInfinite: (...args: unknown[]) => {
      spies.searchInfinite(...args)
      return infinite
    },
  }
})

describe('MemberManagement — 개인/팀 프로젝트 모드', () => {
  beforeEach(() => {
    membersState.data = []
    spies.mutateAsync.mockReset()
    spies.searchInfinite.mockReset()
  })

  it('agentOnly(개인 프로젝트): 「AI 어시스턴트」 헤딩·추가 버튼, 「멤버」 헤딩·역할 선택 없음', () => {
    renderWithProviders(<MemberManagement data-help="project-settings.assistants" projectKey="MY" agentOnly />)
    expect(screen.getByRole('heading', { name: 'AI 어시스턴트' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '멤버' })).not.toBeInTheDocument()
    expect(screen.getByTestId('member-add-trigger')).toHaveTextContent('AI 어시스턴트 추가')
    expect(screen.queryByLabelText('역할')).not.toBeInTheDocument()
  })

  it('팀 프로젝트: 「멤버」 헤딩·「멤버 추가」 버튼·역할 선택', () => {
    renderWithProviders(<MemberManagement data-help="project-settings.members" projectKey="WP" />)
    expect(screen.getByRole('heading', { name: '멤버' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'AI 어시스턴트' })).not.toBeInTheDocument()
    expect(screen.getByTestId('member-add-trigger')).toHaveTextContent('멤버 추가')
    expect(screen.getByLabelText('역할')).toBeInTheDocument()
  })

  // WP-856: 개인 프로젝트의 역할은 고정(주인 = 소유자, AI = 멤버)이라 멤버 행에도 역할 선택을 두지 않고 글자로만 보인다.
  // 주인은 제거할 수도 없어 제거 버튼을 두지 않는다.
  it('agentOnly(개인 프로젝트): 멤버 행의 역할은 선택 없이 글자로만, 주인은 제거 버튼 없음', () => {
    membersState.data = [
      { userId: 1, username: 'me', name: '나', kind: 'HUMAN', role: 'OWNER', active: true },
      { userId: 2, username: 'bot', name: '봇', kind: 'AGENT', role: 'MEMBER', active: true },
    ]
    renderWithProviders(<MemberManagement data-help="project-settings.assistants" projectKey="MY" agentOnly ownerId={1} />)
    expect(screen.queryByRole('combobox', { name: '나 역할' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '봇 역할' })).not.toBeInTheDocument()
    expect(screen.getByTestId('member-role-1')).toHaveTextContent('소유자')
    expect(screen.getByTestId('member-role-2')).toHaveTextContent('멤버')
    // 주인(사람)은 제거할 수 없어 제거 버튼이 없고, AI 는 제거할 수 있다.
    expect(screen.queryByTestId('member-remove-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('member-remove-2')).toBeInTheDocument()
  })

  it('팀 프로젝트: 멤버 행에 역할 선택', () => {
    membersState.data = [
      { userId: 1, username: 'me', name: '나', kind: 'HUMAN', role: 'OWNER', active: true },
    ]
    renderWithProviders(<MemberManagement data-help="project-settings.members" projectKey="WP" />)
    expect(screen.getByRole('combobox', { name: '나 역할' })).toBeInTheDocument()
  })

  // WP-2866: 마지막 동작 열 머리는 보이지 않는 「작업」 이름을 가진다(스크린 리더가 그 열의 뜻을 읽는다).
  it('동작 열 머리는 「작업」으로 읽힌다 (WP-2866)', () => {
    renderWithProviders(<MemberManagement data-help="project-settings.members" projectKey="WP" />)
    expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument()
  })
})

// WP-3066: 보기 전용(VIEWER) 역할 — 추가 고르기·행 고르기·전환 확인창·담당 이슈 영향 안내.
describe('MemberManagement — 보기 전용 역할 (WP-3066)', () => {
  const human = { userId: 1, username: 'kim', name: '김사람', kind: 'HUMAN', role: 'MEMBER', active: true }
  const agent = { userId: 2, username: 'bot', name: '봇', kind: 'AGENT', role: 'MEMBER', active: true }

  beforeEach(() => {
    membersState.data = [human, agent]
    spies.mutateAsync.mockReset()
    spies.searchInfinite.mockReset()
  })

  /** 열린 담당 이슈 조회 응답 — status 를 주면 그 오류로 거절한다. */
  function impactApi(opts: { items?: number; hasMore?: boolean; status?: number } = {}) {
    const queries: URLSearchParams[] = []
    server.use(
      http.get('/api/v1/projects/WP/issues', ({ request }) => {
        queries.push(new URL(request.url).searchParams)
        if (opts.status) return HttpResponse.json({ status: opts.status, message: '실패' }, { status: opts.status })
        const items = Array.from({ length: opts.items ?? 0 }, (_, i) => ({ id: i + 1 }))
        return HttpResponse.json({ items, nextCursor: null, hasMore: opts.hasMore ?? false })
      }),
    )
    return queries
  }

  function renderMembers(canManage = true) {
    return renderWithProviders(<MemberManagement data-help="project-settings.members" projectKey="WP" canManage={canManage} />)
  }

  async function openRowSelect(name: string) {
    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name }))
    return user
  }

  it('추가 역할 고르기에 「보기 전용」이 있다', async () => {
    renderMembers()
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('역할'))
    expect(await screen.findByRole('option', { name: '보기 전용' })).toBeInTheDocument()
  })

  it('사람 행 역할 고르기에는 「보기 전용」이 있고 AI 행에는 없다', async () => {
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    expect(await screen.findByRole('option', { name: '보기 전용' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('option', { name: '보기 전용' })).not.toBeInTheDocument())
    await openRowSelect('봇 역할')
    expect(await screen.findByRole('option', { name: '소유자' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '보기 전용' })).not.toBeInTheDocument()
  })

  it('사람 행을 보기 전용으로 — 확인창에 열린 담당 이슈 수, 「바꾸기」 뒤에 저장', async () => {
    const queries = impactApi({ items: 3 })
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('보기 전용으로 바꾸기')).toBeInTheDocument()
    expect(within(dialog).getByText(/김사람님은 이슈를 만들거나 고칠 수 없고 담당자로 고를 수 없게 됩니다/)).toBeInTheDocument()
    expect(await within(dialog).findByTestId('member-viewer-impact')).toHaveTextContent('지금 담당 중인 열린 이슈 3개는 담당이 그대로 남습니다.')
    expect(queries[0].get('assignee')).toBe('1')
    expect(queries[0].get('status')).toBe('TODO,IN_PROGRESS')
    expect(queries[0].get('size')).toBe('50')
    // 확인 전에는 저장하지 않는다.
    expect(spies.mutateAsync).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(spies.mutateAsync).toHaveBeenCalledWith({ userId: 1, data: { role: 'VIEWER' } }))
  })

  it('「취소」면 저장하지 않는다', async () => {
    impactApi({ items: 1 })
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(spies.mutateAsync).not.toHaveBeenCalled()
  })

  it('담당 이슈 조회가 실패해도 확인창은 열리고 영향 줄 없이 바꿀 수 있다', async () => {
    const queries = impactApi({ status: 500 })
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(queries.length).toBeGreaterThan(0))
    expect(within(dialog).queryByTestId('member-viewer-impact')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(spies.mutateAsync).toHaveBeenCalledWith({ userId: 1, data: { role: 'VIEWER' } }))
  })

  it('담당 이슈가 없으면 영향 줄이 없다', async () => {
    const queries = impactApi({ items: 0 })
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(queries.length).toBeGreaterThan(0))
    expect(within(dialog).queryByTestId('member-viewer-impact')).not.toBeInTheDocument()
  })

  it('담당 이슈가 한 쪽(50개)을 넘으면 「50개 넘게」로 보인다', async () => {
    impactApi({ items: 50, hasMore: true })
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByTestId('member-viewer-impact')).toHaveTextContent('열린 이슈 50개 넘게는 담당이 그대로 남습니다.')
  })

  it('보기 전용 → 멤버는 확인창 없이 바로 저장한다', async () => {
    membersState.data = [{ ...human, role: 'VIEWER' }]
    renderMembers()
    const user = await openRowSelect('김사람 역할')
    await user.click(await screen.findByRole('option', { name: '멤버' }))
    await waitFor(() => expect(spies.mutateAsync).toHaveBeenCalledWith({ userId: 1, data: { role: 'MEMBER' } }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('관리 권한이 없으면 행 역할이 글자 「보기 전용」으로 보인다', () => {
    membersState.data = [{ ...human, role: 'VIEWER' }]
    renderMembers(false)
    expect(screen.getByTestId('member-role-1')).toHaveTextContent('보기 전용')
  })

  it('추가 역할을 보기 전용으로 고르면 고르기 창이 AI 를 뺀 사람만 찾는다', async () => {
    // 고르기 창이 열리면 내 그룹 목록을 부른다 — 이 테스트는 검색 대상(사람/AI)만 본다.
    server.use(http.get('/api/v1/user-groups', () => HttpResponse.json([])))
    renderMembers()
    const user = userEvent.setup()
    // 기본(멤버)에서는 사람·AI 모두(ALL).
    await user.click(screen.getByTestId('member-add-trigger'))
    await waitFor(() => expect(spies.searchInfinite).toHaveBeenCalled())
    expect(spies.searchInfinite.mock.calls.at(-1)?.[1]).toBe('ALL')
    await user.keyboard('{Escape}')
    await user.click(screen.getByLabelText('역할'))
    await user.click(await screen.findByRole('option', { name: '보기 전용' }))
    spies.searchInfinite.mockClear()
    await user.click(screen.getByTestId('member-add-trigger'))
    await waitFor(() => expect(spies.searchInfinite).toHaveBeenCalled())
    expect(spies.searchInfinite.mock.calls.at(-1)?.[1]).toBe('HUMAN')
  })
})
