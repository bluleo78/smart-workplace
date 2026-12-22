// messaging 백엔드 DTO 와 1:1 매칭. 시간 필드는 ISO 8601 string, nullable 은 `... | null`.

import type { ShowAs } from './calendar'
import type { DriveLink } from './drive'

export type UserKind = 'HUMAN' | 'AGENT';
export type ChannelVisibility = 'PUBLIC' | 'PRIVATE';
export type ChannelRole = 'OWNER' | 'ADMIN' | 'MEMBER';

/** 목록 행 미리보기용 마지막 메시지(최상위·미삭제 최신 1건). 메시지가 없으면 null. WP-135 */
export interface LastMessageSummary {
  id: number;
  authorId: number | null;
  authorName: string | null;
  /** 서버가 멘션 치환·공백 접기·120자 자른 본문(첨부만이면 "파일을 보냈습니다") */
  preview: string;
  createdAt: string;
}

export interface ChannelResponse {
  id: number;
  kind: string; // 'CHANNEL'
  name: string;
  visibility: ChannelVisibility;
  member: boolean; // caller 가 멤버인지
  role: ChannelRole | null; // 비멤버면 null
  archived: boolean;
  memberCount: number;
  unreadCount: number; // 읽지 않은 메시지 수
  hasUnreadThreads: boolean; // 내가 팔로우하는 미읽음 스레드 존재 여부
  lastReadMessageId: number | null; // 내 읽음 워터마크(이보다 id 큰 메시지가 미읽음). 비멤버 null
  createdAt: string;
  lastMessage?: LastMessageSummary | null; // 사이드바 목록 응답에만 존재 — 모바일 목록 미리보기
}

export interface ChannelMemberResponse {
  userId: number;
  name: string;
  kind: UserKind;
  role: ChannelRole;
  joinedAt: string;
  active?: boolean; // 이 워크스페이스에서 활성 — false 면 정지된 구성원(WP-723). 없으면 활성으로 본다
  // 직접 멤버 행인가(WP-1058) — false 면 비공개 채널에 멤버로 둔 조직도 부서(하위 부서 포함)로만 들어온 사람.
  direct: boolean;
  // 이 사람을 덮는 이 채널의 멤버 부서 id(WP-1058) — 부서 펼침·「개발팀에도 속함」 안내·내보내기 확인 문구가 쓴다. 부서와 무관하면 빈 목록.
  viaGroupIds: number[];
}

/** 비공개 채널 멤버로 둔 조직도 부서 한 줄(WP-1058) — 「개발팀 · 12명」. 부서와 하위 부서의 활성 사람이 채널 멤버가 된다. */
export interface ChannelMemberGroup {
  groupId: number;
  name: string;
  // 지금 이 부서(하위 포함)로 들어오는 활성 사람 수(중복 제외).
  memberCount: number;
  addedAt: string;
}

/** 메시지 내 멘션된 사용자 정보. */
export interface MentionResponse {
  id: number;
  username: string;
  name: string;
  kind: UserKind;
}

/** 메시지의 이모지별 리액션 집계. reacted = 내가 누른 여부. */
export interface ReactionResponse {
  emoji: string;
  count: number;
  reacted: boolean;
}

/** 반응자 1명(WP-106). 호버 카드·전체 보기에서만 지연 조회한다. */
export interface ReactorResponse {
  userId: number;
  name: string;
  kind: UserKind;
}

/** 반응자 페이지(keyset). nextCursor 가 null 이면 마지막. 먼저 누른 사람부터. */
export interface ReactorPage {
  items: ReactorResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** 메시지에 첨부된 파일 1건. content 는 별도 인증 엔드포인트로 blob 다운로드. */
export interface MessageAttachment {
  fileId: number;
  messageId: number;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  attachedById: number;
  attachedByName: string;
  attachedAt: string;
}

/** L3 위임 확인 제안. AI 가 이슈 또는 일정 생성을 제안할 때 메시지에 첨부되는 객체. */
export interface MessageProposal {
  id: number;
  proposedByUserId: number; // 위임 요청자(이 userId 만 승인/거부 가능)
  actionType: string; // 'CREATE_ISSUE' | 'calendar.create_event'
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED';
  title: string | null; // 생성할 이슈/일정 제목
  priority: string | null; // 우선순위(선택 — 이슈 전용)
  projectName: string | null; // 대상 프로젝트명(선택 — 이슈 전용)
  projectKey: string | null; // 대상 프로젝트 키(선택 — 이슈 전용)
  candidates: { key: string; name: string }[]; // 위임 가능한 프로젝트 후보 목록(이슈 전용)
  resultIssueKey: string | null; // 이슈=이슈키, 일정="event:{id}" (CONFIRMED 일 때만)
  // --- 일정(calendar.create_event) 전용 필드 ---
  startsAt: string | null; // 시작 일시(OffsetDateTime ISO 문자열)
  endsAt: string | null; // 종료 일시(OffsetDateTime ISO 문자열)
  location: string | null; // 장소(선택)
  allDay: boolean | null; // 하루종일 여부
  conflicts: { id?: number | null; title: string; startsAt: string; endsAt: string }[] | null; // 서버 계산 충돌 일정 목록
  attendees: { userId: number; name: string }[] | null; // #852: 초대 참석자(주최자 제외). 승인 시 그대로 초대된다
  showAs?: ShowAs | null; // 표시 형식(WP-2928). 없거나 busy 면 카드에 보이지 않는다
}

export interface MessageResponse {
  id: number;
  channelId: number;
  authorId: number;
  authorName: string;
  authorKind: UserKind;
  body: string;
  mentions: MentionResponse[]; // 메시지 내 @멘션 목록
  parentMessageId: number | null; // 스레드 답글이면 부모 id
  replyCount: number; // 이 메시지에 달린 답글 수
  unreadReplyCount: number; // 내가 팔로우하는 스레드면 미읽음 답글 수, 아니면 0
  followed: boolean; // 이 스레드(부모) 팔로우 여부
  reactions: ReactionResponse[]; // 이모지별 집계
  attachments: MessageAttachment[]; // 첨부 파일 목록
  driveLinks: DriveLink[]; // 드라이브 연결 파일 링크 목록 (#80)
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  proposal?: MessageProposal | null; // L3 위임 제안(제안 없는 메시지엔 null/undefined)
  // 본문 URL 의 Open Graph 미리보기(WP-874) — 처음 나오는 서로 다른 URL 3개까지. 서버는 늘 배열을 주지만 낙관적 메시지엔 없다.
  linkPreviews?: LinkPreview[];
  // 보낸 사람이 미리보기를 지웠는지(WP-896) — 우리 앱 링크 카드도 함께 감춘다. 낙관적 메시지·구 서버 응답엔 없다(false 로 본다).
  linkPreviewsDismissed?: boolean;
}

// 링크 미리보기 카드 1장(WP-874). 썸네일 원문 주소는 내보내지 않는다 — hasImage 면 서버 프록시 경로로 받는다.
export interface LinkPreview {
  position: number; // 메시지 안 순서(이미지 경로의 {position})
  url: string; // 정규화한 링크(href)
  title: string;
  description: string | null;
  siteName: string | null;
  hasImage: boolean;
}

export interface MessagePage {
  items: MessageResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}

// #65 2단계: 크로스채널 스레드 인박스 카드.
export interface ThreadInboxItem {
  rootMessage: MessageResponse; // 스레드 루트(unreadReplyCount/followed 채워짐)
  channelName: string | null; // DM 은 null — 카드는 상대 이름을 보인다(WP-1083)
  channelKind: 'CHANNEL' | 'DM'; // DM 스레드는 DM 화면(/chat/dms)으로 연다(WP-1083)
  lastReplyAt: string; // ISO, 최근 답글 시각
}

export interface ThreadInboxPage {
  items: ThreadInboxItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface CreateChannelRequest {
  name: string;
  visibility: ChannelVisibility;
}

export interface RenameChannelRequest {
  name: string;
}

export interface AddMemberRequest {
  userId: number;
}

export interface UpdateRoleRequest {
  role: ChannelRole;
}

export interface CreateMessageRequest {
  body: string;
  parentMessageId?: number | null; // 스레드 답글 작성 시
  fileIds?: number[]; // 사전 업로드된 첨부 파일 id 목록
  driveFileIds?: number[]; // 드라이브 연결 파일 id 목록 (#80)
}

/** DM 참여자(본인 포함). */
export interface DmParticipant {
  userId: number;
  name: string;
  kind: UserKind;
  active?: boolean; // 이 워크스페이스에서 활성 — false 면 정지된 구성원(WP-723). 없으면 활성으로 본다
}

/** DM 읽음 표시(WP-1176) — 대화 상대 한 사람이 어디까지·언제 읽었는지(GET /messaging/channels/{id}/read-states). */
export interface ChannelReadState {
  userId: number;
  name: string;
  /** 읽은 마지막 메시지 id — 이 id 이하의 메시지를 읽었다. */
  lastReadMessageId: number;
  /** 그 위치까지 읽은 시각(ISO). 이 기능 전에 읽은 위치면 null(언제 읽었는지 모름). */
  readAt: string | null;
}

/** DM 1건 — name 이 없으므로 참여자에서 표시명 파생. */
export interface DmResponse {
  id: number;
  participants: DmParticipant[];
  lastMessageAt: string | null;
  unreadCount: number; // 읽지 않은 메시지 수
  createdAt: string;
  lastMessage?: LastMessageSummary | null; // 사이드바 목록 응답에만 존재 — 모바일 목록 미리보기
}

/** DM 생성 요청 — 본인 제외 타겟. */
export interface CreateDmRequest {
  userIds: number[];
}

// #76: 채널 연동 드라이브 공간 ensure 응답.
export interface ChannelDriveSpaceResponse {
  spaceId: number
  archived: boolean
}

export interface CatchupGroup {
  text: string
  sourceMessageIds: number[]
}

export interface CatchupMention {
  messageId: number
  authorName: string
  snippet: string
}

export interface ChannelCatchupResponse {
  unreadCount: number
  /** 요약에 넣은 수 — 미읽음이 상한(200)을 넘으면 가장 최근 것만 넣어 unreadCount 보다 작다(WP-1183). 예전 서버는 주지 않는다. */
  summarizedCount?: number
  decisions: CatchupGroup[]
  yourTurn: CatchupMention[]
  discussion: CatchupGroup[]
}
