// 게시판 E2E 공용 응답(WP-3158) — 데이터는 화면 테스트와 같은 팩토리를 쓴다.
import type { Page } from '@playwright/test'

import type { BoardListLayout } from '../../../src/types/board'
import {
  createBoardDetail,
  createBoardPostDetail,
  createBoardPostRow,
  createBoardSummary,
  createPersonRef,
  createPostPage,
} from '../../../src/test/kits/board/factories'
import { mockApi } from '../../fixtures/api-mock'

export const LONG_TITLE = '2027년 연말 정산 일정과 제출 서류 안내 — 홈택스 간소화 자료를 내려받아 아래 양식과 함께 제출해 주세요'

/** 전사 「공지사항」(1번)과 101번 글. canEdit 이면 글의 수정·삭제가 보인다. 게시판 만들기 권한을 준다.
 * listLayout 은 목록 모양, summary 는 첫 글의 요약이다. */
export async function stubBoard(
  page: Page,
  { canEdit = false, boardName, listLayout, summary: firstSummary }: { canEdit?: boolean; boardName?: string; listLayout?: BoardListLayout; summary?: string } = {},
) {
  const name = boardName ? { name: boardName } : {}
  const layout = listLayout ? { listLayout } : {}
  const summary = createBoardSummary({ canManage: true, ...name, ...layout })
  const author = createPersonRef({ name: '김경영', department: '경영지원팀' })
  const rows = [
    createBoardPostRow({ title: LONG_TITLE, author, hasAttachment: true, commentCount: 3, viewCount: 214, ...(firstSummary ? { summary: firstSummary } : {}) }),
    createBoardPostRow({ id: 102, postNo: 127, title: '신규 입사자 소개', author, commentCount: 7 }),
    createBoardPostRow({ id: 103, postNo: 126, title: '연말 휴무 기간 고객 문의 대응 순번', author }),
  ]
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['board:manage'])
  await mockApi(page, 'GET', '/api/v1/boards', [summary])
  await mockApi(page, 'GET', '/api/v1/boards/1', createBoardDetail({ canManage: true, ...name, ...layout }))
  await mockApi(page, 'GET', '/api/v1/boards/1/posts', createPostPage(rows, { totalElements: 45, totalPages: 3 }))
  await mockApi(page, 'GET', '/api/v1/boards/1/mention-candidates', [])
  await mockApi(
    page,
    'GET',
    '/api/v1/board-posts/101',
    createBoardPostDetail({
      title: LONG_TITLE,
      author,
      canEdit,
      body: '올해 연말 정산은 1월 6일부터 1월 16일까지 진행합니다.\n\n- 제출 기한: 2027-01-16 18:00\n- 문의: 경영지원팀',
      attachments: [{ fileId: 9, name: '2027_연말정산_안내_최종_경영지원팀_배포본.pdf', mimeType: 'application/pdf', sizeBytes: 1_258_291 }],
    }),
  )
  await mockApi(page, 'GET', '/api/v1/board-posts/101/comments', [])
  await page.route(
    (url) => url.pathname === '/api/v1/board-posts/101/view',
    (route) => route.fulfill({ status: 204 }),
  )
}
