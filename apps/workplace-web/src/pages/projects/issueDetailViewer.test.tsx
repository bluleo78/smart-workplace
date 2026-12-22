// 보기 전용 멤버의 이슈 상세 문구(WP-3066) — 잠김 표시·팝오버·댓글 안내가 보기 전용 문구로 바뀌고, 접수함(OPEN)은 기존 문구를 지킨다.
// 서버가 viewerCan* 를 false 로 내므로 편집 게이트 자체는 그대로고, 여기서는 문구 선택만 확인한다.
import { screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

/** 편집 권한이 모두 없는 상세 — 보기 전용·접수함 비멤버가 받는 응답 모양. */
const lockedDetail = () =>
  createIssueDetail({
    summary: createIssue({ id: 1, number: 1, title: '잠긴 이슈' }),
    viewerCanEditContent: false,
    viewerCanEditWorkflow: false,
    viewerCanDelete: false,
    viewerCanComment: false,
  })

describe('이슈 상세 — 보기 전용 문구', () => {
  test('TEAM + VIEWER: 「보기 전용」 힌트·팝오버·댓글 안내, 상태 선택은 잠긴다', async () => {
    const { user } = await openIssueDetail({
      detail: lockedDetail(),
      project: { type: 'TEAM', viewerRole: 'VIEWER', viewerIsMember: false },
    })
    const hint = await screen.findByTestId('issue-workflow-locked-hint')
    expect(hint).toHaveTextContent('보기 전용')
    expect(hint).not.toHaveTextContent('멤버만 변경')
    await user.click(hint)
    expect(await screen.findByTestId('issue-workflow-locked-popover')).toHaveTextContent('보기 전용 멤버는 이슈를 바꿀 수 없습니다.')
    expect(screen.getByTestId('comment-locked-notice')).toHaveTextContent('보기 전용 멤버는 댓글을 달 수 없습니다')
    expect(screen.getByTestId('issue-status-select')).toBeDisabled()
  })

  test('OPEN + VIEWER: 기존 「멤버만 변경」·「이 프로젝트 멤버만 댓글을 달 수 있습니다」 유지', async () => {
    await openIssueDetail({
      detail: lockedDetail(),
      project: { type: 'OPEN', viewerRole: 'VIEWER', viewerIsMember: false },
    })
    expect(await screen.findByTestId('issue-workflow-locked-hint')).toHaveTextContent('멤버만 변경')
    expect(screen.getByTestId('comment-locked-notice')).toHaveTextContent('이 프로젝트 멤버만 댓글을 달 수 있습니다')
  })

  test('TEAM + VIEWER: 하위 태스크 추가 칸이 없다', async () => {
    await openIssueDetail({
      detail: createIssueDetail({
        summary: createIssue({ id: 1, number: 1, title: '잠긴 이슈' }),
        viewerCanEditContent: false,
        viewerCanEditWorkflow: false,
        viewerCanDelete: false,
        viewerCanComment: false,
      }),
      project: { type: 'TEAM', viewerRole: 'VIEWER', viewerIsMember: false },
    })
    expect(await screen.findByTestId('issue-children-section')).toBeInTheDocument()
    expect(screen.queryByTestId('child-add-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('child-add-input')).not.toBeInTheDocument()
  })

  // 회사 ADMIN 이 VIEWER 행을 가진 경우 — 서버가 ADMIN 우회로 상세의 viewerCanEditWorkflow 를 true 로 내린다.
  test('TEAM + VIEWER 행의 회사 ADMIN: 하위 태스크 추가 칸이 남는다', async () => {
    await openIssueDetail({
      detail: createIssueDetail({
        summary: createIssue({ id: 1, number: 1, title: '관리자 이슈' }),
        viewerCanEditContent: true,
        viewerCanEditWorkflow: true,
        viewerCanDelete: true,
        viewerCanComment: true,
      }),
      project: { type: 'TEAM', viewerRole: 'VIEWER', viewerIsMember: true },
    })
    expect(await screen.findByTestId('child-add-form')).toBeInTheDocument()
  })

  test('TEAM + MEMBER: 하위 태스크 추가 칸은 그대로 있다', async () => {
    await openIssueDetail({
      detail: createIssueDetail({
        summary: createIssue({ id: 1, number: 1, title: '열린 이슈' }),
        viewerCanEditContent: true,
        viewerCanEditWorkflow: true,
        viewerCanDelete: true,
        viewerCanComment: true,
      }),
      project: { type: 'TEAM', viewerRole: 'MEMBER', viewerIsMember: true },
    })
    expect(await screen.findByTestId('child-add-form')).toBeInTheDocument()
  })
})
