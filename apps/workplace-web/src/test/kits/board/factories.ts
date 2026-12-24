// 게시판 화면 테스트 데이터(WP-3158) — 서버 DTO(com.workplace.board.dto)와 같은 모양의 기본값을 만들고 테스트가 필요한 필드만 덮는다.
import type {
  BoardComment,
  BoardDetail,
  BoardPostDetail,
  BoardPostDraftDetail,
  BoardPostDraftRow,
  BoardPostRow,
  BoardReadStatus,
  BoardSummary,
  PersonRef,
} from '@/types/board'
import type { PageResponse } from '@/types/common'

/** 사람 표시 기본값. */
export function createPersonRef(over: Partial<PersonRef> = {}): PersonRef {
  return { userId: 2, name: '김경영', kind: 'HUMAN', department: '경영지원팀', avatarUrl: null, ...over }
}

/** 게시판 목록 한 줄 — 기본은 누구나 쓰는 전사 게시판(관리 권한 없음). */
export function createBoardSummary(over: Partial<BoardSummary> = {}): BoardSummary {
  return {
    id: 1,
    name: '공지사항',
    description: null,
    scope: 'COMPANY',
    departmentId: null,
    departmentName: null,
    writePolicy: 'ALL',
    commentsEnabled: true,
    listLayout: 'TABLE',
    mustReadEnabled: false,
    readStatusEnabled: false,
    pinEnabled: false,
    canManage: false,
    canWrite: true,
    muted: false,
    ...over,
  }
}

/** 게시판 상세 — 관리자 1명. */
export function createBoardDetail(over: Partial<BoardDetail> = {}): BoardDetail {
  return {
    ...createBoardSummary(),
    admins: [createPersonRef()],
    members: [],
    memberGroups: [],
    memberCount: 12,
    version: 0,
    ...over,
  }
}

/** 글 목록 한 줄. */
export function createBoardPostRow(over: Partial<BoardPostRow> = {}): BoardPostRow {
  return {
    id: 101,
    boardId: 1,
    boardName: '공지사항',
    postNo: 128,
    title: '신규 입사자 소개',
    author: createPersonRef(),
    createdAt: '2026-12-22T03:00:00Z',
    viewCount: 32,
    commentCount: 0,
    hasAttachment: false,
    bookmarked: false,
    summary: '새로 합류한 분들을 소개합니다.',
    coverImageUrl: null,
    mustRead: false,
    pinned: false,
    readCount: null,
    targetCount: null,
    url: 'https://works.example/board/posts/101',
    matchedAttachment: null,
    ...over,
  }
}

/** 쪽 응답 — totalElements·totalPages 를 안 주면 content 로 정한다. */
export function createPostPage(
  content: BoardPostRow[],
  over: Partial<PageResponse<BoardPostRow>> = {},
): PageResponse<BoardPostRow> {
  return { content, page: 0, size: 20, totalElements: content.length, totalPages: content.length ? 1 : 0, ...over }
}

/** 글 상세 — 전사 「공지사항」의 101번 글(첨부 없음, 남의 글). */
export function createBoardPostDetail(over: Partial<BoardPostDetail> = {}): BoardPostDetail {
  return {
    ...createBoardPostRow(),
    body: '연말 정산 안내입니다.',
    mentions: [],
    attachments: [],
    version: 3,
    updatedAt: '2026-12-22T03:00:00Z',
    edited: false,
    canEdit: false,
    commentsEnabled: true,
    board: { id: 1, name: '공지사항', scope: 'COMPANY', departmentName: null },
    mustReadUntil: null,
    pinnedUntil: null,
    canConfirm: false,
    confirmedAt: null,
    canViewReadStatus: false,
    aiDrafted: false,
    ...over,
  }
}

/** 댓글 한 건 — 기본은 남의 댓글(고치기·지우기 불가). */
export function createBoardComment(over: Partial<BoardComment> = {}): BoardComment {
  return {
    id: 501,
    author: createPersonRef(),
    body: '확인했습니다',
    createdAt: '2026-12-22T04:00:00Z',
    updatedAt: '2026-12-22T04:00:00Z',
    edited: false,
    canEdit: false,
    canDelete: false,
    ...over,
  }
}

/** 읽음 현황(WP-3167) — 기본은 3명 중 1명이 읽었고 다시 알림을 보낼 수 있다. */
export function createReadStatus(over: Partial<BoardReadStatus> = {}): BoardReadStatus {
  return {
    total: 3,
    readCount: 1,
    read: [{ person: createPersonRef(), confirmedAt: '2026-12-22T01:00:00Z' }],
    unread: [
      createPersonRef({ userId: 3, name: '박개발', department: '개발본부' }),
      createPersonRef({ userId: 4, name: '최신입', department: null }),
    ],
    remindedToday: false,
    canRemind: true,
    ...over,
  }
}

/** 확인할 AI 초안 목록 한 줄(WP-3169). */
export function createBoardDraftRow(over: Partial<BoardPostDraftRow> = {}): BoardPostDraftRow {
  return {
    id: 1,
    boardId: 1,
    boardName: '공지사항',
    title: '연말 휴무 안내',
    createdBy: createPersonRef({ userId: 9, name: '공지 도우미', kind: 'AGENT' }),
    createdAt: '2026-12-23T01:00:00Z',
    ...over,
  }
}

/** 초안 상세 — 확인할 사람은 로그인 사용자(id 1)이고 게시할 수 있다. */
export function createBoardDraftDetail(over: Partial<BoardPostDraftDetail> = {}): BoardPostDraftDetail {
  return {
    ...createBoardDraftRow(),
    body: '31일은 쉽니다',
    mentions: [],
    canPublish: true,
    reviewer: createPersonRef({ userId: 1, name: 'Tester' }),
    ...over,
  }
}
