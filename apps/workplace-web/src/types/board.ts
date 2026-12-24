// 게시판(WP-3158) 타입 — 서버 DTO(com.workplace.board.dto)와 1:1.
import type { MentionResponse } from './messaging'

export type BoardScope = 'COMPANY' | 'DEPARTMENT' | 'MEMBERS'
export type BoardWritePolicy = 'ALL' | 'ADMINS'
/** 글 목록 모양(WP-3168). */
export type BoardListLayout = 'TABLE' | 'CARD'

/** 게시판 응답의 사람 표시 — 지워진 사용자는 userId null·name 「알 수 없음」. */
export interface PersonRef {
  userId: number | null
  name: string
  kind: 'HUMAN' | 'AGENT' | null
  /** 직접 속한 조직도 부서 중 이름순 첫 번째. */
  department: string | null
  /** 기본 아바타면 null. */
  avatarUrl: string | null
}

/** 게시판 목록 한 줄 — canManage·canWrite·muted 는 요청한 사람 기준. */
export interface BoardSummary {
  id: number
  name: string
  description: string | null
  scope: BoardScope
  /** 부서 범위일 때만. 부서가 지워지면 null. */
  departmentId: number | null
  departmentName: string | null
  writePolicy: BoardWritePolicy
  commentsEnabled: boolean
  listLayout: BoardListLayout
  // 글 기능(WP-3167) — 필독 지정·읽음 현황·상단 고정.
  mustReadEnabled: boolean
  readStatusEnabled: boolean
  pinEnabled: boolean
  canManage: boolean
  canWrite: boolean
  muted: boolean
}

/** 게시판 상세 — 관리자·지정 대상·인원 수를 더한다. */
export interface BoardDetail extends BoardSummary {
  admins: PersonRef[]
  members: PersonRef[]
  memberGroups: { id: number; name: string }[]
  /** 범위 안 활성 사람 수(AI 제외). */
  memberCount: number
  /** 설정 저장 때 그대로 돌려보낸다 — 어긋나면 409. */
  version: number
}

/** 게시판 만들기·설정 요청. */
export interface SaveBoardRequest {
  name: string
  description: string | null
  scope: BoardScope
  departmentId: number | null
  memberUserIds: number[]
  memberGroupIds: number[]
  writePolicy: BoardWritePolicy
  commentsEnabled: boolean
  mustReadEnabled: boolean
  readStatusEnabled: boolean
  pinEnabled: boolean
  adminUserIds: number[]
  listLayout: BoardListLayout
  /** 설정을 고칠 때만 — 화면을 연 때의 version. */
  version?: number
}

/** 첨부로만 맞은 글의 맞은 첨부(WP-3451) — 이름이 맞았으면 excerpt 는 null. */
export interface MatchedAttachment {
  fileName: string
  excerpt: string | null
}

/** 게시판·최근·북마크 목록의 한 줄. */
export interface BoardPostRow {
  id: number
  boardId: number
  boardName: string
  postNo: number
  title: string
  author: PersonRef
  createdAt: string
  viewCount: number
  commentCount: number
  hasAttachment: boolean
  bookmarked: boolean
  /** 본문 앞부분의 평문(최대 120자) — 없으면 빈 문자열. */
  summary: string
  /** 본문의 첫 그림(게시판 그림 경로·https) — 없으면 null. */
  coverImageUrl: string | null
  /** 지금 필독 중·고정 중(WP-3167). */
  mustRead: boolean
  pinned: boolean
  /** 필독 중이고 게시판이 읽음 현황을 켰을 때만, 아니면 null. */
  readCount: number | null
  targetCount: number | null
  /** 글 화면 절대 주소(WP-3169) — 서버에 공개 웹 주소가 없으면 빠진다. */
  url?: string
  /** 검색 결과에서 첨부로만 맞은 글에만(WP-3451). */
  matchedAttachment?: MatchedAttachment | null
}

/** 글 첨부 — 업로드 응답과 상세의 항목이 같은 모양. */
export interface BoardAttachment {
  fileId: number
  name: string
  mimeType: string
  sizeBytes: number
}

/** 필독·상단 고정 끝 날짜(YYYY-MM-DD, 그날까지 포함, null 은 끔)(WP-3167). */
export interface BoardPostNotice {
  mustReadUntil: string | null
  pinnedUntil: string | null
}

/** 글 쓰기·고치기 요청. attachmentFileIds 는 저장 뒤의 첨부 전체(보여 줄 순서). */
export interface SaveBoardPostRequest {
  title: string
  body: string
  attachmentFileIds: number[]
  /** 고칠 때만 — 폼을 연 때의 version. */
  version?: number
  /** 빼면 만들 때는 없음, 고칠 때는 그대로. 있으면 두 날짜를 통째로 바꾼다(WP-3167). */
  notice?: BoardPostNotice
  /** 테넌트 관리자만(WP-3446) — 빼면 그대로(새 글은 나). */
  authorId?: number
  /** 테넌트 관리자만(WP-3446). +09:00 을 붙인 시각 — 빼면 그대로(새 글은 등록 시각). */
  createdAt?: string
  /** 게시할 AI 초안(WP-3169) — 새 글에만. 그사이 게시·버려졌으면 409 BOARD_DRAFT_GONE. */
  draftId?: number
}

/** 글 상세 — 목록 전용 요약·표지는 없다. */
export interface BoardPostDetail extends Omit<BoardPostRow, 'summary' | 'coverImageUrl'> {
  body: string
  mentions: MentionResponse[]
  attachments: BoardAttachment[]
  /** 고칠 때 그대로 돌려보낸다 — 어긋나면 409. */
  version: number
  updatedAt: string
  edited: boolean
  canEdit: boolean
  commentsEnabled: boolean
  board: { id: number; name: string; scope: BoardScope; departmentName: string | null }
  // 저장한 끝 날짜 — 지났거나 기능이 꺼져도 그대로 온다(WP-3167).
  mustReadUntil: string | null
  pinnedUntil: string | null
  /** 필독 중·내가 대상·아직 확인 안 함. */
  canConfirm: boolean
  confirmedAt: string | null
  canViewReadStatus: boolean
  /** AI 초안에서 게시한 글(WP-3169). */
  aiDrafted: boolean
}

/** 댓글 한 건. */
export interface BoardComment {
  id: number
  author: PersonRef
  body: string
  createdAt: string
  updatedAt: string
  edited: boolean
  canEdit: boolean
  canDelete: boolean
}

/** 필독 글의 읽음 현황(WP-3167) — 명단은 이름순. */
export interface BoardReadStatus {
  total: number
  readCount: number
  read: { person: PersonRef; confirmedAt: string }[]
  unread: PersonRef[]
  remindedToday: boolean
  canRemind: boolean
}

/** 내가 확인할 AI 초안 한 줄(WP-3169). */
export interface BoardPostDraftRow {
  id: number
  boardId: number
  boardName: string
  title: string
  /** 만든 쪽 — AI 계정이거나, 홈 AI 처럼 요청한 사람 이름으로 부른 경우 나 자신. */
  createdBy: PersonRef
  createdAt: string
}

/** 초안 상세(WP-3169) — 글쓰기 화면이 채우는 값. */
export interface BoardPostDraftDetail extends BoardPostDraftRow {
  body: string
  mentions: MentionResponse[]
  /** 확인할 사람이 지금 그 게시판에 쓸 수 있는가. */
  canPublish: boolean
  reviewer: PersonRef
  /** 글쓰기 화면의 절대 주소 — 서버에 공개 웹 주소가 없으면 빠진다. */
  url?: string
}
