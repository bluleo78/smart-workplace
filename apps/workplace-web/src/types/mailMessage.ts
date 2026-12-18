// 받은편지함/보낸편지함 메시지 DTO — 백엔드 com.workplace.mail.dto 와 1:1 매칭.

import type { IssuePriority } from './issue';

/** 대화 묶음 참여자(WP-2982) — me 는 내 계정 주소라 화면에서 「나」로 보인다. */
export interface MailConversationParticipant {
  address: string;
  name: string | null;
  me: boolean;
}

/**
 * 대화 묶음 정보(WP-2982) — 목록을 view=conversation 으로 받을 때 대표 행에 붙는다(서버 계약, 바꾸지 않음).
 * folderMessageIds 는 일괄 작업이 묶음을 푸는 메일 id(상한이 있어 잘리면 folderMessageTruncated=true).
 */
export interface MailConversationInfo {
  messageCount: number;
  participants: MailConversationParticipant[];
  unread: boolean;
  folderMessageIds: number[];
  folderMessageTruncated: boolean;
}

/** 메일 목록 한 행(본문 제외, 미리보기 snippet 포함). */
export interface EmailMessageSummary {
  id: number;
  accountId: number;
  threadId: string;
  fromAddress: string | null;
  fromName: string | null;
  subject: string | null;
  snippet: string | null;
  receivedAt: string | null;
  seen: boolean;
  /** WP-1741 별표 — 메일 서버 플래그(IMAP \Flagged, Outlook flag)와 양방향으로 맞는다. */
  flagged: boolean;
  hasAttachment: boolean;
  aiCategory: string | null;
  aiNeedsReply: boolean | null;
  /** WP-186·WP-1347: 분류가 없음(시도 여부 무관) → "분류 전" 배지 */
  categoryPending: boolean;
  /** WP-1347: 분류 재시도를 모두 소진한 최종 실패 → 「분류 전」 배지 title 만 「분류하지 못했습니다」로 바뀐다. 옛 응답엔 없을 수 있다. */
  categoryFailed?: boolean;
  /**
   * WP-1325: 보낸 사람이 이 워크스페이스 구성원이 아님(외부 메일) → 「외부」 태그. 목록 API 만 채우고 판정할 수 없으면 null.
   * 다른 응답·테스트 데이터에는 없을 수 있어 선택 필드다(없으면 표시하지 않음).
   */
  externalSender?: boolean | null;
  /**
   * WP-1341: aiCategory 가 내가 직접 바꾼 분류인가 — 목록 배지 앞 사람 아이콘(「내가 정한 분류」).
   * 개인 비서 분류·공용 분류면 false. 옛 응답·테스트 데이터에는 없을 수 있어 선택 필드다(없으면 false).
   */
  categoryByMe?: boolean;
  /**
   * WP-1742: 메일의 원래 메일함 표시 이름(받은편지함·보낸편지함·보관·내 메일함 이름) — 별표 모아 보기 목록만 채우고 그 밖은 null.
   * 옛 응답·테스트 데이터에는 없을 수 있어 선택 필드다.
   */
  folderName?: string | null;
  /**
   * WP-1742: 메일의 원래 메일함 id(서버 메일함 목록 MailServerFolder.id 와 같은 공간) — 앱이 보낸 메일 기록처럼 서버 메일함이 아니면 null.
   * 별표 모아 보기 목록만 채운다. 화면의 작업 판정(옮기기 대상)은 표시 이름이 아니라 이 값과 folderRole 로 한다.
   */
  folderId?: number | null;
  /** WP-1742: 원래 메일함 역할 — 'INBOX'·'SENT'·'ARCHIVE'·'USER' 등(서버 email_folder.role, 받은·보낸편지함은 서버가 판정해 채움). 별표 목록만. */
  folderRole?: string | null;
  /** 기밀 표시(WP-2029) — 기밀로 보낸 메일이면 true. 없으면 false 취급. */
  confidential?: boolean;
  /** WP-2982: 대화 묶음 목록(view=conversation)의 대표 행만 채운다 — 「한 통씩」 목록·펼친 메일에는 없거나 null. */
  conversation?: MailConversationInfo | null;
}

/** WP-965 목록 다음 페이지 커서 — 앞 페이지 마지막 행의 receivedAt·id(서버 정렬 키). */
export interface MailListCursor {
  receivedAt: string | null;
  id: number;
}

/**
 * WP-965 받은편지함·보낸편지함 이전 메일 더 가져오기 결과 — 백엔드 MailOlderResult 와 1:1.
 * running=true 면 같은 폴더를 이미 가져오는 중이라 이번 요청은 아무것도 하지 않았다(hasMore=true). hasMore=false 면 「더 이전 메일 없음」.
 */
export interface MailOlderResult {
  running: boolean;
  fetched: number;
  saved: number;
  syncedSince: string | null;
  hasMore: boolean;
}

/** 첨부 메타(바이너리 미저장 — 다운로드는 후속). */
export interface EmailAttachmentMeta {
  id: number;
  filename: string | null;
  contentType: string | null;
  sizeBytes: number;
  contentId: string | null;
}

/** 메일 본문 단건(헤더 + text/html 본문 + 첨부 메타). */
export interface EmailMessageDetail {
  id: number;
  threadId: string;
  messageId: string | null;
  fromAddress: string | null;
  fromName: string | null;
  toAddresses: string | null;
  ccAddresses: string | null;
  bccAddresses: string | null;
  subject: string | null;
  sentAt: string | null;
  receivedAt: string | null;
  seen: boolean;
  /** WP-1741 별표(목록 행과 같은 값) — 읽기 창 「별표」/「별표 해제」 단추가 이 값을 본다. */
  flagged: boolean;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: EmailAttachmentMeta[];
  /** WP-986 일정 초대(iCalendar METHOD:REQUEST·CANCEL) 메일이면 초대 정보, 아니면 null — 본문 위 초대 카드로 보인다. */
  calendarInvite: CalendarInvite | null;
  /** WP-1341 유효 분류(직접 > 개인 비서 > 공용) — 상세 「분류」 메뉴의 현재 값. 옛 응답에는 없을 수 있다(없으면 분류 없음). */
  aiCategory?: string | null;
  /** WP-1341 aiCategory 가 내가 직접 바꾼 분류인가 — 메뉴의 「AI 분류로 되돌리기」 노출, 되돌리기 값 판정. */
  categoryByMe?: boolean;
  /** WP-1364 Gen:iA Works 에서 보낸 메일(발신 헤더 표지)이면 true — 보낸 사람 옆 작은 표시. 없으면 false 취급. */
  sentByGeniaWorks?: boolean;
  /** 기밀 표시(WP-2029) — 기밀로 보낸 메일이면 true. 없으면 false 취급. */
  confidential?: boolean;
  /** WP-2982: 대화 묶음 목록(view=conversation)의 대표 행만 채운다 — 「한 통씩」 목록·펼친 메일에는 없거나 null. */
  conversation?: MailConversationInfo | null;
}

/** WP-986 초대 메일의 내 응답 — 백엔드 CalendarInvite.myResponse 와 1:1(캘린더 RsvpStatus 와 같은 값). */
export type CalendarInviteResponse = 'NEEDS_ACTION' | 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

/**
 * WP-986 메일에 담긴 일정 초대 — 백엔드 CalendarInvite DTO 와 1:1.
 * 판정은 iCalendar 규칙(METHOD/UID/SEQUENCE)만 쓴다. canRespond 는 서버가 정한다(REQUEST·최신·응답 수단 있음).
 */
export interface CalendarInvite {
  method: 'REQUEST' | 'CANCEL';
  uid: string;
  sequence: number;
  summary: string | null;
  /** 시작 시각(ISO-8601, 오프셋 포함). */
  start: string;
  /** 끝 시각(ISO-8601) — 초대에 없으면 null. 종일이면 배타적(다음 날 0시). */
  end: string | null;
  allDay: boolean;
  location: string | null;
  organizer: { name: string | null; email: string } | null;
  attendeeCount: number;
  myResponse: CalendarInviteResponse;
  /** 내 캘린더에 있는 같은 UID 일정 id — 있으면 「캘린더에서 보기」. */
  eventId: number | null;
  /** 더 최신 SEQUENCE 의 초대를 알고 있다(이 메일은 옛 초대). */
  outdated: boolean;
  /** 이 메일에서 응답할 수 있는가(REQUEST && !outdated && 응답 수단 있음). */
  canRespond: boolean;
  /** 이 메일을 주최자가 보냈다(iCalendar ORGANIZER = 메일 From·Sender). false 인 취소 메일은 내 캘린더를 건드리지 않았다. */
  fromOrganizer: boolean;
  /** REQUEST — 주최자가 보내지 않은 같은 일정의 더 새 초대·취소 메일이 있다(낡음 판정에는 안 세서 응답은 그대로 된다). */
  unverifiedNewer: boolean;
}

/** WP-986 초대 응답 요청 — POST /mail/messages/{id}/invite-response 본문. */
export interface InviteResponseRequest {
  response: Exclude<CalendarInviteResponse, 'NEEDS_ACTION'>;
}

/** 수동 동기화 1회 결과 요약. */
export interface MailSyncResult {
  fetched: number;
  saved: number;
}

/** 수동 동기화 진행 상태(폴링). phase: 'LIST' | 'BODIES' | 'IDLE'. */
export interface MailSyncStatus {
  phase: 'LIST' | 'BODIES' | 'IDLE';
  total: number;
  done: number;
  running: boolean;
}

/** 메일 폴더(받은편지함/보낸편지함). */
export type MailFolder = 'INBOX' | 'SENT';

/** AI 분류 5종 — ⚠️ 백엔드 CATEGORIES 와 값·순서 일치(WP-186). */
export const MAIL_CATEGORIES = ['업무', '개인', '알림', '프로모션', '뉴스레터'] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number];

/** WP-186 사이드바 안 읽은 수 — byCategory.업무 는 미분류 포함. */
export interface MailUnreadCounts {
  classificationActive: boolean;
  inbox: number;
  byCategory: Record<MailCategory, number>;
  needsReply: number;
  /** WP-1742: 별표 메일 수(휴지통 제외 모든 메일함, 읽음 여부와 무관) — 사이드바 「별표」 숫자. 옛 서버 응답엔 없을 수 있다. */
  flagged?: number;
}

/** 메일 발송 요청(새 메일·답장·전달 공용). 백엔드 MailSendRequest 와 1:1. */
export interface MailSendRequest {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  inReplyToMessageId: number | null;
  /** 인용문 cid 이미지 재첨부 대상(WP-69) — 생략하면 인라인 파트 없음. */
  inlineImages?: MailInlineRef[];
  /** 작성창에서 먼저 올린 첨부 id(WP-574, POST /mail/compose-attachments 응답 id). 생략·빈 목록이면 없음. */
  attachmentIds?: number[];
  /** 전달하며 함께 보낼 받은 메일 원본 첨부 id(WP-574, email_attachment.id). 생략·빈 목록이면 없음. */
  forwardAttachmentIds?: number[];
  /** 이 작성의 임시저장 id(WP-577) — 보내면 서버가 그 임시저장을 지운다. 저장된 적 없으면 생략. */
  draftId?: number;
  /** 본문에 붙여 넣은 이미지(WP-947) — attachmentIds 가운데 본문이 cid: 로 참조하는 업로드. 그 업로드는 첨부가 아니라 인라인 파트로 간다. */
  inlineUploads?: MailInlineRef[];
  /**
   * 작성 문맥(WP-1786) — 보내기 대기 행(임시보관)에 남겨, 되돌리거나 보내지 못해 다시 열 때 전달·답장이 원본 연결(인용문 다시 만들기)을 잃지 않게 한다.
   * 생략하면 서버가 추정한다(답장 원본 → reply, 전달 첨부 → forward).
   */
  mode?: 'new' | 'reply' | 'forward';
  /** 답장·전달의 원본 메일 id — 전달은 inReplyToMessageId 가 없어 이것으로만 원본을 안다. */
  sourceMessageId?: number | null;
  /** 작성 중 인용문을 지웠는가 — 되돌려 열 때 인용문을 되살리지 않는다. */
  quoteRemoved?: boolean;
  /** 예약 보내기(WP-1787) — 이 시각(ISO-8601)에 보낸다. 생략하면 바로(10초 되돌리기) 보낸다. 지금부터 1분 뒤 이후여야 한다. */
  sendAt?: string;
  /** 기밀 표시(WP-2029) — 켜면 서버가 제목 앞에 「[기밀] 」을 붙이고 Sensitivity 헤더를 싣는다. 생략하면 false. */
  confidential?: boolean;
}

/**
 * 작성창 첨부 업로드 응답(WP-574) — POST /mail/compose-attachments(201)가 파일 하나를 임시 보관하고 돌려주는 메타.
 * 발송 때 이 id 를 MailSendRequest.attachmentIds 로 넘긴다.
 */
export interface ComposeAttachmentUpload {
  id: number;
  name: string;
  size: number;
  mimeType: string;
  /** 이 시각(ISO-8601)까지 보내지 않으면 서버가 지운다(올린 뒤 24시간). */
  expiresAt: string;
}

/** 받는사람 자동완성의 최근 수신인(WP-945) — 내가 최근 보낸 메일의 수신인 한 명. */
export interface RecentRecipient {
  address: string;
  name: string | null;
  lastSentAt: string | null;
  sentCount: number;
}

/**
 * 보내기 결과(WP-1786) — 메일은 아직 나가지 않았다. 서버 대기열에 올라 sendAt(지금 + 10초)까지 되돌릴 수 있고, 그 뒤 스케줄러가 보낸다.
 * draftId 는 대기 행이 된 임시보관 id — 되돌리기(POST /mail/drafts/{draftId}/cancel-send)의 키다.
 */
export interface QueuedSend {
  draftId: number;
  /** 보내기로 정한 시각(ISO-8601). */
  sendAt: string;
}

/** 본문 인라인 이미지 참조 — 보내기·임시저장 요청 공용(inlineImages = 인용 원본 첨부, inlineUploads = 붙여 넣은 이미지 업로드). */
export interface MailInlineRef {
  attachmentId: number;
  contentId: string;
}

/** 초안 코칭 노트 1건. */
export interface CoachingNote {
  dimension: 'TONE' | 'CLARITY' | 'COMPLETENESS'
  message: string
}

/** 초안 코칭 응답. */
export interface MailDraftCoaching {
  notes: CoachingNote[]
  improvedBodyHtml: string
}

/** 초안 코칭 요청. */
export interface DraftCoachingRequest {
  accountId: number
  bodyHtml: string
  bodyText: string
  inReplyToMessageId: number | null
}

/**
 * WP-576 새 메일 AI 초안 요청 — 사용자 지시 + 지금 작성창의 받는사람·참조·제목(모델이 참고).
 * instruction 은 필수·4000자 이하(어기면 서버가 400 오류). subject 가 비었거나 null 일 때만 서버가 제목을 만든다.
 */
export interface ComposeDraftRequest {
  instruction: string
  to: string[]
  cc: string[]
  subject: string | null
}

/**
 * WP-576 새 메일 AI 초안(미영속). body 는 평문.
 * subject 는 요청 제목이 비었을 때만 채워지고, 요청에 제목이 있었으면 null(사용자 제목을 덮지 않는다).
 */
export interface ComposeDraftResult {
  subject: string | null
  body: string
}

/** #520 메일→이슈 AI 초안(미영속). */
export interface MailIssueDraft {
  title: string
  body: string
  priority: IssuePriority
  suggestedProjectKey: string | null
  // WP-954: 프로젝트마다 보낸 사람을 보고자로 고를 수 있는지(그 프로젝트를 볼 수 있음)·기본인지(멤버이거나 OPEN). 구버전 서버엔 없다.
  candidateProjects: { key: string; name: string; senderSelectable?: boolean; senderDefault?: boolean }[]
  // WP-954: 보낸 사람 — member = 이 워크스페이스 활성 사람 구성원(나 제외), self = 내가 보낸 메일. 구버전 서버엔 없다.
  sender?: { address: string | null; name: string | null; member: boolean; self: boolean }
}

/** #520 메일→이슈 승격 요청. */
export interface PromoteToIssuePayload {
  projectKey: string
  title: string
  body?: string
  priority?: IssuePriority
  assigneeIds?: number[]
  // WP-954: 보고자 — SENDER 면 보낸 사람, 생략·ME 면 나.
  reporter?: 'ME' | 'SENDER'
}

/** WP-149 메일 AI 요약 표시 상태 — READY 카드 · SKIPPED "AI 요약" 버튼 · EMPTY 숨김. */
export type MailAiSummaryStatus = 'READY' | 'SKIPPED' | 'EMPTY'

/** GET/POST /mail/messages/{id}/summary 응답. status 는 WP-149 이전 응답 호환을 위해 선택. */
export interface MailAiSummary {
  summary: string | null
  status?: MailAiSummaryStatus
}

/**
 * WP-1341 분류 직접 바꾸기 결과 — 백엔드 MailCategoryChange 와 1:1.
 * learnable 이면 웹이 이어서 학습(learnMailCategory)을 부른다(개인 비서·AI 기억이 켜져 있고 분류가 실제로 바뀐 경우).
 */
export interface MailCategoryChange {
  aiCategory: string | null;
  categoryByMe: boolean;
  learnable: boolean;
}

/** WP-1341 바꾸기 전 메일의 분류 상태 — 메뉴의 ✓·되돌리기 항목, 바꾼 뒤 [되돌리기] 값과 학습의 「바꾸기 전」에 쓴다. */
export interface MailCategoryState {
  /** 지금 보이는 유효 분류(직접 > 개인 비서 > 공용). 없으면 null. */
  aiCategory: string | null;
  /** 그 분류가 내가 직접 바꾼 것인가. */
  categoryByMe: boolean;
}

/** 메일 요약·상세에서 분류 상태를 만든다 — 목록 행·열린 상세가 같은 규칙(없으면 null·false)을 쓰게 한 곳에 둔다(WP-1346). */
export function toCategoryState(m: { aiCategory?: string | null; categoryByMe?: boolean }): MailCategoryState {
  return { aiCategory: m.aiCategory ?? null, categoryByMe: m.categoryByMe ?? false };
}

/**
 * WP-1341 분류 교정 학습 결과 — 백엔드 LearnMailCategoryResponse 와 1:1.
 * CREATE(새 기억)·UPDATE(기존 기억 고침)일 때만 「AI 비서가 기억했습니다」 알림을 띄운다. previousContent 는 UPDATE 의 고치기 전 문장.
 */
export interface LearnMailCategoryResult {
  action: 'CREATE' | 'UPDATE' | 'NONE';
  memoryId: number | null;
  content: string | null;
  previousContent: string | null;
}
