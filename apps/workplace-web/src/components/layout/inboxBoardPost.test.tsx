// 게시판 새 글 알림 인박스 행(WP-3158) — 「○○님이 「게시판」에 글을 올렸습니다」와 글 제목 줄, 빈 값 폴백.
import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'

import { notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'
import type { NotificationResponse } from '@/types/notification'

/** 서버가 보내는 모양 — 이슈 필드는 null. */
function boardPost(over: Partial<NotificationResponse> = {}): NotificationResponse {
  return {
    ...notif({ type: 'BOARD_POST_CREATED', actorName: '김개발', actorKind: 'HUMAN', commentId: null }),
    issueId: null,
    projectKey: null,
    issueNumber: null,
    issueTitle: null,
    boardPostId: 31,
    boardPostTitle: '휴무 안내',
    boardId: 4,
    boardName: '공지',
    ...over,
  } as unknown as NotificationResponse
}

test('BOARD_POST_CREATED text names author, board and title', async () => {
  renderInbox({ inbox: [boardPost()] })
  const row = await screen.findByTestId('inbox-item')
  expect(row).toHaveTextContent('김개발님이 「공지」에 글을 올렸습니다')
  expect(within(row).getByText('휴무 안내')).toHaveAttribute('title', '휴무 안내')
})

test('게시판·제목·행위자가 비어 와도 행이 깨지지 않는다', async () => {
  renderInbox({ inbox: [boardPost({ actorName: null, boardName: null, boardPostTitle: null })] })
  const row = await screen.findByTestId('inbox-item')
  expect(row).toHaveTextContent('시스템님이 게시판에 글을 올렸습니다')
  expect(within(row).getByText('게시글')).toBeInTheDocument()
  expect(row).not.toHaveTextContent('null')
  // 이슈 키 모양(WP-12)이 섞이지 않는다.
  expect(row).not.toHaveTextContent(/[A-Z][A-Z0-9]*-\d+/)
})

test('초안 확인 부탁은 만든 AI 표식·게시판·제목을 보인다(WP-3169)', async () => {
  renderInbox({
    inbox: [
      boardPost({
        type: 'BOARD_POST_DRAFT_REVIEW',
        actorName: '공지 도우미',
        actorKind: 'AGENT',
        boardPostId: null,
        boardPostDraftId: 7,
        boardPostTitle: '점검 안내',
      }),
    ],
  })
  const row = await screen.findByTestId('inbox-item')
  expect(row).toHaveTextContent('님이 「공지」 글 초안 확인을 부탁했습니다')
  expect(within(row).getByText('에이전트')).toBeInTheDocument()
  expect(within(row).getByText('점검 안내')).toHaveAttribute('title', '점검 안내')
})
