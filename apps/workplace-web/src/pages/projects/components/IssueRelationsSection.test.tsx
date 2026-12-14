// 이슈 「관계」 그룹 본문 — 편집 권한 분기(WP-503 을 잇는다)와 묶음 표시(WP-887).
// 서버는 멤버만 관계·의존성·외부 링크를 바꾸게 한다. 비멤버(disabled)에겐 제거·수정 조작을 그리지 않아 누른 뒤 403 을 받는 일이 없게 한다.
// 화면 배선(그룹 머리 「＋ 관계 추가」가 사라지는지)은 E2E(open-issue-permissions)가 맡는다(WP-413).
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import type { IssueExternalLinkView, IssueLinkSummary, IssueRelationView } from '../../../types/issue'
import { IssueRelationsSection } from './IssueRelationsSection'

const removeDep = vi.hoisted(() => vi.fn())
vi.mock('../../../hooks/queries/useIssueDependencies', () => ({
  useAddIssueDependency: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveIssueDependency: () => ({ mutate: removeDep }),
}))
vi.mock('../../../hooks/queries/useIssueRelations', () => ({
  useAddIssueRelation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveIssueRelation: () => ({ mutate: vi.fn() }),
  useAddIssueExternalLink: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateIssueExternalLink: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveIssueExternalLink: () => ({ mutate: vi.fn() }),
  useIssueLookup: () => ({ data: [], isFetching: false, isError: false }),
}))
vi.mock('../../../hooks/queries/useIssueRelationTypes', () => ({
  useIssueRelationTypes: () => ({ data: undefined, isError: false }),
}))
vi.mock('@/hooks/useIsCoarsePointer', () => ({ useIsCoarsePointer: () => false }))

const type = { id: 1, name: 'TASK', colorToken: 'BLUE', icon: 'Circle' } as const

const link = {
  number: 3,
  title: '선행 작업',
  status: 'IN_PROGRESS',
  dueDate: null,
  type,
} as IssueLinkSummary

const relation: IssueRelationView = {
  id: 9,
  typeId: 2,
  typeCode: 'RELATES',
  label: '관련',
  side: 'source',
  issue: { projectKey: 'WPV', number: 28, title: '다른 프로젝트 이슈', status: 'TODO', type },
}

const external: IssueExternalLinkView = {
  id: 5,
  typeId: 6,
  typeCode: 'PARENT_EPIC',
  label: '에픽에 속함',
  side: 'source',
  url: 'https://iacloud.atlassian.net/browse/CL-1867',
  key: 'CL-1867',
  title: 'v1.7.0 버그 픽스',
}

function renderSection(disabled: boolean, overrides: Partial<Parameters<typeof IssueRelationsSection>[0]> = {}) {
  return renderWithProviders(
    <IssueRelationsSection
      projectKey="OPNQA"
      issueNumber={1}
      blockedBy={[link]}
      blocks={[]}
      relations={[relation]}
      externalLinks={[external]}
      disabled={disabled}
      {...overrides}
    />,
  )
}

describe('IssueRelationsSection — 편집 권한', () => {
  it('편집 가능(멤버): 차단·관계·외부 링크 줄에 제거·수정 조작이 있다', () => {
    renderSection(false)
    expect(screen.getByTestId('issue-link-remove-3')).toBeInTheDocument()
    expect(screen.getByTestId('issue-relation-remove-9')).toBeInTheDocument()
    expect(screen.getByTestId('issue-external-link-edit-5')).toBeInTheDocument()
    expect(screen.getByTestId('issue-external-link-remove-5')).toBeInTheDocument()
  })

  it('편집 불가(OPEN 비멤버): 줄은 그대로 보이고 제거·수정 조작은 없다', () => {
    renderSection(true)
    expect(screen.getByTestId('issue-link-row-3')).toHaveTextContent('선행 작업')
    expect(screen.getByTestId('issue-relation-row-9')).toHaveTextContent('다른 프로젝트 이슈')
    expect(screen.getByTestId('issue-external-link-row-5')).toHaveTextContent('v1.7.0 버그 픽스')
    expect(screen.queryByTestId('issue-link-remove-3')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-relation-remove-9')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-external-link-edit-5')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-external-link-remove-5')).not.toBeInTheDocument()
  })
})

describe('IssueRelationsSection — 묶음 표시', () => {
  it('줄이 있는 묶음만 그리고, 같은 프로젝트는 #번호 · 다른 프로젝트는 키로 보인다', () => {
    renderSection(false)
    // 차단됨만 있고 차단 중은 비어 있어 「차단 중」 묶음이 없다.
    expect(screen.getByTestId('blocked-by-list')).toBeInTheDocument()
    expect(screen.queryByTestId('blocks-list')).not.toBeInTheDocument()
    expect(screen.getByText('차단됨 (선행 필요)')).toBeInTheDocument()
    expect(screen.queryByText('차단 중')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('issue-link-row-3')).getByText('#3')).toBeInTheDocument()
    expect(within(screen.getByTestId('issue-relation-row-9')).getByText('WPV-28')).toBeInTheDocument()
    expect(within(screen.getByTestId('issue-relation-row-9')).getByRole('link')).toHaveAttribute(
      'href',
      '/projects/WPV/issues/28',
    )
  })

  it('외부 링크는 말·키·제목을 보이고 새 탭으로 연다(opener 를 끊는다)', () => {
    renderSection(false)
    const row = screen.getByTestId('issue-external-link-row-5')
    expect(row).toHaveTextContent('에픽에 속함')
    expect(row).toHaveTextContent('CL-1867')
    const a = within(row).getByRole('link')
    expect(a).toHaveAttribute('href', external.url)
    expect(a).toHaveAttribute('target', '_blank')
    expect(a).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('아무 관계도 없으면 「없음」 한 줄', () => {
    renderSection(false, { blockedBy: [], relations: [], externalLinks: [] })
    expect(screen.getByTestId('issue-relations-section')).toHaveTextContent('없음')
    expect(screen.queryByTestId('blocked-by-list')).not.toBeInTheDocument()
  })
})

// WP-1875: × 단추 접근 이름에 상대 이슈가 들어가야 스크린리더가 어느 줄을 제거하는지 구분한다.
describe('IssueRelationsSection — 제거 단추 접근 이름', () => {
  it('관계 두 개의 × 단추 이름이 서로 다르고 각 상대 이슈 키·제목을 담는다', () => {
    const other: IssueRelationView = {
      ...relation,
      id: 10,
      issue: { projectKey: 'OPNQA', number: 41, title: '같은 프로젝트 이슈', status: 'TODO', type },
    }
    renderSection(false, { relations: [relation, other] })
    expect(screen.getByTestId('issue-relation-remove-9')).toHaveAccessibleName('WPV-28 다른 프로젝트 이슈 관계 제거')
    expect(screen.getByTestId('issue-relation-remove-10')).toHaveAccessibleName('#41 같은 프로젝트 이슈 관계 제거')
  })

  it('차단 줄 × 단추 이름도 상대 이슈 키·제목을 담는다', () => {
    renderSection(false)
    expect(screen.getByTestId('issue-link-remove-3')).toHaveAccessibleName('#3 선행 작업 차단 제거')
  })
})

// WP-2509 — 다른 프로젝트 이슈와의 차단: 키·링크·삭제 대상, 읽을 수 없는 줄(hidden).
describe('IssueRelationsSection — 다른 프로젝트 차단', () => {
  beforeEach(() => removeDep.mockClear())

  const crossBlockers = [
    { ...link, number: 5, projectKey: 'OTH', title: 'a', hidden: false },
    { ...link, number: 5, projectKey: 'OPNQA', title: 'b', hidden: false },
    { number: 0, projectKey: null, hidden: true, title: null, status: 'TODO', type: null },
    { number: 0, projectKey: null, hidden: true, title: null, status: 'IN_PROGRESS', type: null },
  ] as unknown as IssueLinkSummary[]

  it('번호가 같은 두 프로젝트 줄은 키·링크가 따로고, hidden 줄은 여럿이어도 모두 그려지며 키·링크·제거가 없다', () => {
    renderSection(false, { blockedBy: crossBlockers, relations: [], externalLinks: [] })
    const list = screen.getByTestId('blocked-by-list')
    expect(within(list).getByText('OTH-5')).toBeInTheDocument()
    expect(within(list).getByText('#5')).toBeInTheDocument()
    expect(within(list).getByRole('link', { name: 'a' })).toHaveAttribute('href', '/projects/OTH/issues/5')
    expect(within(list).getByRole('link', { name: 'b' })).toHaveAttribute('href', '/projects/OPNQA/issues/5')
    const hidden = within(list).getAllByTestId('issue-link-hidden')
    expect(hidden).toHaveLength(2)
    hidden.forEach((h) => {
      expect(h).toHaveTextContent('볼 수 없는 이슈')
      expect(within(h).queryByRole('link')).not.toBeInTheDocument()
      // 상태 아이콘 트리거는 단추 역할이라(WP-2841) 제거 단추만 없는지 이름으로 본다.
      expect(within(h).queryByRole('button', { name: /제거/ })).not.toBeInTheDocument()
    })
  })

  it('다른 프로젝트 줄을 제거하면 그 줄의 projectKey 를 otherProjectKey 로, 같은 프로젝트 줄은 보내지 않는다', async () => {
    renderSection(false, { blockedBy: crossBlockers, relations: [], externalLinks: [] })
    await userEvent.click(screen.getByTestId('issue-link-remove-OTH-5'))
    expect(removeDep).toHaveBeenLastCalledWith({ otherNumber: 5, direction: 'blockedBy', otherProjectKey: 'OTH' })
    await userEvent.click(screen.getByTestId('issue-link-remove-5'))
    expect(removeDep).toHaveBeenLastCalledWith({ otherNumber: 5, direction: 'blockedBy', otherProjectKey: undefined })
  })
})
