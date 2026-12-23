// 알림 라우팅/표시 공용 유틸 — InboxPanel·알림 위젯·합성 레이어가 공유한다.
// (NotificationsBody 의 로컬 함수를 추출해 규칙이 드리프트되지 않게 단일화.)
import type { IssueRef } from '@/hooks/queries/prefetchIssueOnIntent'
import { issueChatPath } from '@/lib/agentWork'
import { documentPath } from '@/lib/approval/boxes'
import { calendarEventPath } from '@/lib/appUrl'
import { boardDraftPath, boardPostPath } from '@/lib/boardPaths'
import { CONNECTED_APPS_PATH } from '@/lib/connectedApps'
import { mailDraftPath } from '@/lib/mailDraftLink'
import { MAIL_TODO_DELAYED_LABEL } from '@/lib/notifText'
import type { NotificationResponse } from '@/types/notification'

/**
 * 캘린더(일정) 기반 알림 판별 — REMINDER/CALENDAR_INVITED/CALENDAR_RSVP_CHANGED/CALENDAR_EVENT_UPDATED 는
 * issueId/projectKey 없이 eventId 만 채워진다(백엔드 insertEventNotification/insertReminder 공통 형태, #489).
 * CALENDAR_EVENT_CANCELED(WP-712)는 지운 일정이라 eventId 도 없다 — 캘린더 첫 화면으로 간다.
 */
export function isCalendarType(n: NotificationResponse): boolean {
  return (
    n.type === 'REMINDER' ||
    n.type === 'CALENDAR_INVITED' ||
    n.type === 'CALENDAR_RSVP_CHANGED' ||
    n.type === 'CALENDAR_EVENT_UPDATED' ||
    n.type === 'CALENDAR_EVENT_CANCELED'
  )
}

/**
 * 이슈 챗에서 생긴 알림 판별(WP-452) — AI 질문·이슈 챗 멘션. 이슈 상세를 챗 드로워가 열린 채로(`?chat=1`,
 * useIssueChatDrawerParam 과 같은 딥링크) 연다. 서버 푸시 url(PushContentService.issueUrl)과 같은 규칙.
 */
export function isIssueChatType(n: NotificationResponse): boolean {
  return n.type === 'AI_QUESTION' || n.type === 'ISSUE_CHAT_MENTION'
}

/**
 * 노트 공유 알림 판별(WP-579) — 공유받음·접근 요청·접근 승인. issueId/eventId 없이 wikiPageId 만 채워진다.
 * 서버 푸시 url(PushContentService.wikiUrl)과 같은 규칙으로 /wiki/open/{pageId} 로 연다.
 */
export function isWikiShareType(n: NotificationResponse): boolean {
  return (
    n.type === 'WIKI_SHARED' ||
    n.type === 'WIKI_SHARE_ACCESS_REQUESTED' ||
    n.type === 'WIKI_SHARE_ACCESS_APPROVED'
  )
}

/** 게시판 알림 판별 — 새 글(WP-3158)·필독 확인 요청(WP-3167). issueId/eventId/wikiPageId 없이 boardPostId 만 채워진다. */
export function isBoardPostType(n: { type?: unknown }): boolean {
  return n.type === 'BOARD_POST_CREATED' || n.type === 'BOARD_POST_REMINDED'
}

/** 게시판 글 초안 확인 부탁(WP-3169) — 글 알림과 달리 boardPostDraftId 를 가리킨다. */
export function isBoardDraftType(n: { type?: unknown }): boolean {
  return n.type === 'BOARD_POST_DRAFT_REVIEW'
}

/** 초안 확인 부탁의 행 제목(WP-3169) — 초안 제목. 비어 오면 「글 초안」. */
export function boardDraftLabel(n: NotificationResponse): string {
  return n.boardPostTitle || '글 초안'
}

/** 결재 알림 판별(WP-3196) — 6종 모두. issueId/eventId 없이 approvalDocumentId 만 채워진다. */
export function isApprovalType(n: { type?: unknown }): boolean {
  return typeof n.type === 'string' && n.type.startsWith('APPROVAL_')
}

/** 결재 알림의 행 제목(WP-3196) — 「[문서번호] 제목」, 번호가 없으면 제목만, 제목도 없으면 「결재 문서」. */
export function approvalLabel(n: NotificationResponse): string {
  const title = n.approvalTitle || '결재 문서'
  return n.approvalDocNumber ? `[${n.approvalDocNumber}] ${title}` : title
}

/** 결재 알림 종류 → 문서 목록 문맥(box) — 서버 푸시 URL 과 같은 표. */
const APPROVAL_BOX: Record<string, string> = {
  APPROVAL_TURN: 'pending',
  APPROVAL_REFERENCE: 'reference',
  APPROVAL_APPROVED: 'my-approved',
  APPROVAL_REJECTED: 'my-rejected',
  APPROVAL_HELD: 'my-in-progress',
  APPROVAL_APPROVER_UNAVAILABLE: 'my-in-progress',
}

/** 게시판 새 글 알림의 행 제목(WP-3158) — 글 제목. 비어 오면 「게시글」. */
export function boardPostLabel(n: NotificationResponse): string {
  return n.boardPostTitle || '게시글'
}

/**
 * 개인 비서 연결 해제 알림 판별(WP-1170) — 이슈·일정·노트 id 없이 온다. 다시 연결할 내 비서 설정으로 연다.
 */
export function isPersonalAssistantRevokedType(n: NotificationResponse): boolean {
  return n.type === 'PERSONAL_ASSISTANT_REVOKED'
}

/** 개인 비서 연결 해제 알림의 행 제목·이동 주소(WP-1170) — 대상 객체가 없어 고정값을 쓴다. */
export const PERSONAL_ASSISTANT_LABEL = '개인 비서'
export const PERSONAL_ASSISTANT_SETTINGS_PATH = '/settings/assistant'

/**
 * 개인 비서 로그인 만료 알림 판별(WP-2175) — 만료 7일 전(PERSONAL_ASSISTANT_LOGIN_EXPIRING)·만료(PERSONAL_ASSISTANT_LOGIN_EXPIRED).
 * 행위자·이슈·일정·노트 id 없이 오고 본문은 message(서버가 만든 완성 문장). 다시 로그인해야 비서를 쓸 수 있으므로 내 비서 설정으로 연다.
 */
export function isAssistantLoginExpiryType(n: NotificationResponse): boolean {
  return (
    n.type === 'PERSONAL_ASSISTANT_LOGIN_EXPIRING' ||
    n.type === 'PERSONAL_ASSISTANT_LOGIN_EXPIRED'
  )
}

/** 개인 비서 로그인 만료 알림의 행 제목·딥링크 라벨(WP-2175) — 예정과 만료는 다시 로그인해야 하는 시점이 달라 나뉜다. */
export function assistantLoginExpiryLabel(n: NotificationResponse): string {
  return n.type === 'PERSONAL_ASSISTANT_LOGIN_EXPIRED'
    ? '개인 비서 로그인 만료'
    : '개인 비서 로그인 만료 예정'
}

/**
 * 비서·작업 AI 계정 사용 한도 알림 판별(WP-2108) — 이슈·일정·노트 id 없이 온다. 서버가 범위를 statusName 에, 비서 AGENT 를 actorId 에 싣는다.
 */
export function isAiLimitWaitType(n: NotificationResponse): boolean {
  return n.type === 'AI_ASSISTANT_LIMIT_WAIT'
}

/** AI 사용 한도 알림의 행 제목(WP-2108) — 대상 객체가 없어 고정값을 쓴다. */
export const AI_LIMIT_WAIT_LABEL = 'AI 사용 한도'

/**
 * AI 사용 한도 알림의 이동 주소(WP-2108) — 서버 푸시 url(PushContentService)과 같은 규칙.
 * 공통 비서는 그 비서 상세(`/settings/agents/{id}`, 비서 id 가 없으면 에이전트 목록), 작업 AI 계정은 AI 계정 화면, 그 밖(개인 비서·모르는 범위)은 내 비서 설정.
 */
export function aiLimitWaitPath(n: NotificationResponse): string {
  if (n.statusName === 'WORKSPACE_ASSISTANT') {
    return n.actorId != null ? `/settings/agents/${n.actorId}` : '/settings/agents'
  }
  if (n.statusName === 'AGENT_ACCOUNT') return '/settings/agents/accounts'
  return PERSONAL_ASSISTANT_SETTINGS_PATH
}

/** AI 실행 환경 노드 디스크 알림 판별(WP-2361) — 행위자·이슈·일정·노트 id 없이 오는 관리자용 시스템 알림. */
export function isAgentNodeDiskType(n: NotificationResponse): boolean {
  return n.type === 'AGENT_NODE_DISK'
}

/** AI 실행 환경 디스크 알림의 행 제목(WP-2361) — 대상 객체가 없어 고정값을 쓴다. */
export const AGENT_NODE_DISK_LABEL = 'AI 실행 환경 디스크'

/** AI 실행 환경 디스크 알림의 이동 주소(WP-2361) — 노드·위치를 정리할 수 있는 AI 실행 환경 화면. */
export const AGENT_NODE_DISK_PATH = '/settings/agents/locations'

/**
 * 새 앱 연결 알림 판별(WP-1686) — 내 계정에 OAuth 앱(Claude 커넥터 등)이 연결됐다. 행위자·이슈·일정·노트 id 없이 온다.
 * 내가 한 일이 아니면 끊을 수 있도록 설정 › API 토큰의 「연결된 앱」 절로 연다(WP-1687).
 */
export function isOAuthAppConnectedType(n: NotificationResponse): boolean {
  return n.type === 'OAUTH_APP_CONNECTED'
}

/** 새 앱 연결 알림의 행 제목·이동 주소(WP-1686) — 대상 객체가 없어 고정값을 쓴다. */
export const OAUTH_APP_LABEL = '앱 연결'
// 새 앱 연결 알림의 이동 주소(CONNECTED_APPS_PATH)는 「연결된 앱」 절의 id 와 같은 앵커를 써야 해 lib/connectedApps.ts 한곳에 둔다(WP-1687).

/**
 * 메일 보내기 실패 알림 판별(WP-1786) — 보내기 대기열의 내 메일이 나가지 못했거나 결과를 모른다. 행위자·이슈·일정·노트 id 없이
 * 메일 제목(message)과 그 임시보관 id(mailDraftId)만 온다. 그 임시보관을 쓰기 창으로 열어 고치거나 다시 보내게 한다.
 */
export function isMailSendFailedType(n: NotificationResponse): boolean {
  return n.type === 'MAIL_SEND_FAILED'
}

/**
 * 회신 대기 지연 알림 판별(WP-2394) — 이슈로 담은 회신 대기 할 일이 3영업일 동안 답을 받지 못했다. 행위자·이슈·일정·노트 id 없이 제안 제목(message)만 온다.
 */
export function isMailTodoDelayedType(n: NotificationResponse): boolean {
  return n.type === 'MAIL_TODO_DELAYED'
}

/** 회신 대기 지연 알림의 행 제목(WP-2394) — 대상 객체가 할 일 목록이라 고정값을 쓴다. 서버 푸시 제목과 같은 문구. */
export { MAIL_TODO_DELAYED_LABEL }

/**
 * 회신 대기 지연 알림의 이동 주소(WP-2394) — 할 일 화면(메일 계정 경로 아래 ?folder=todos)의 「담은 할 일」 탭. 알림에는 메일 계정 id 가 없어
 * 계정 없는 /mail 로 보내고, 메일 화면이 첫 계정으로 옮기며 folder=todos·tab 을 이어 붙인다(MailInboxPage). 서버 푸시 url(PushContentService)과 같은 글자.
 */
export const MAIL_TODO_DELAYED_PATH = '/mail?folder=todos&tab=accepted'

/**
 * 워크플로우 차례 알림 판별(WP-2267) — 진입(WORKFLOW_TURN)·타이머 재촉(REMIND)·에스컬레이션(ESCALATE, WP-1987) 셋을 하나로 본다.
 * 서버 NotificationType.isWorkflowTurn() 과 같은 묶음이라 호출처가 세 종류를 나열하지 않게 한다.
 */
export function isWorkflowTurnType(n: NotificationResponse): boolean {
  return (
    n.type === 'WORKFLOW_TURN' ||
    n.type === 'WORKFLOW_TURN_REMIND' ||
    n.type === 'WORKFLOW_TURN_ESCALATE'
  )
}

/** 메일 보내기 실패 알림의 행 제목 — 메일 제목. 비었으면 서버와 같은 「(제목 없음)」(WP-1786). */
export function mailSendFailedLabel(n: NotificationResponse): string {
  return n.message || '(제목 없음)'
}

/**
 * 알림 대상 라우트 해소 — InboxPanel/알림 위젯과 동일 규칙.
 * 캘린더 알림(REMINDER/CALENDAR_INVITED/CALENDAR_RSVP_CHANGED)은 캘린더로, 그 외 이슈 타입은 이슈 상세로.
 * 이슈 챗 알림(AI_QUESTION/ISSUE_CHAT_MENTION)은 이슈 상세 + 챗 드로워(`?chat=1`)로 — 상태 알림(권한 필요·차단됨)인 AI_QUESTION 도 같다.
 * AI 작업 검토 요청·실패(AI_REVIEW_REQUESTED/AI_WORK_FAILED, WP-913)는 결과를 볼 이슈 상세 그대로(챗 드로워 없음).
 * 워크플로우 되돌림 한도(WORKFLOW_VISIT_LIMIT, WP-1985)도 실행을 확인할 이슈 상세 그대로(아래 이슈 분기).
 * 워크플로우 차례 알림(WORKFLOW_TURN[WP-2267]·REMIND/ESCALATE[WP-1987])도 같다.
 * 식별 정보가 없으면 인박스 대용(내 작업)으로 폴백(데드 클릭 방지).
 *
 * 캘린더 알림은 메일 알림(`/mail/:accountId?messageId=N`)과 동일 수준으로 해당 일정까지
 * 정밀 딥링크한다 — eventId 를 쿼리파라미터로 실어 CalendarPage 가 소비(#659, 사람 결정).
 * eventId 가 없으면(백엔드가 못 채운 경우) 기존대로 `/calendar` 로 폴백.
 *
 * 노트 공유 알림(WP-579)은 `/wiki/open/{pageId}` — 그 화면이 `GET /wiki/pages/{id}/entry` 로 멤버면 노트로, 공유 대상이면
 * 공유 화면으로 보낸다. 접근 요청은 공유한 사람(스페이스 편집자)이 받으므로 공유 창을 연 채로(`?share=1`).
 *
 * 개인 비서 연결 해제 알림(WP-1170)은 다시 연결하는 곳인 내 비서 설정(`/settings/assistant`)으로 간다.
 * 개인 비서 로그인 만료 알림(WP-2175)도 다시 로그인하는 곳인 같은 내 비서 설정으로 간다.
 * AI 사용 한도 알림(WP-2108)은 범위에 따라 내 비서 설정·공통 비서 상세·AI 계정 화면으로 간다(aiLimitWaitPath).
 * 새 앱 연결 알림(WP-1686)은 연결을 끊을 수 있는 설정 › API 토큰의 「연결된 앱」 절(`/settings/tokens#connected-apps`, WP-1687)로 간다.
 * 메일 보내기 실패 알림(WP-1786)은 그 임시보관을 메인 창 쓰기 창으로 여는 `/mail?draftId=N`(MailDraftDeepLink 가 받는다)으로,
 * id 가 없으면 메일 첫 화면으로 간다.
 * 회신 대기 지연 알림(WP-2394)은 할 일 화면의 「담은 할 일」 탭(MAIL_TODO_DELAYED_PATH)으로 간다.
 * 게시판 새 글 알림(WP-3158)은 그 글(`/board/posts/{id}`)로 간다 — 서버 푸시 url 과 같은 규칙.
 */
export function notifTarget(n: NotificationResponse): string {
  if (isPersonalAssistantRevokedType(n)) return PERSONAL_ASSISTANT_SETTINGS_PATH
  // WP-2175: 이슈 키가 남아 있어도 이슈 상세로 새지 않게 이슈 분기보다 먼저 본다(계정 알림이라 이슈 식별자가 없다).
  if (isAssistantLoginExpiryType(n)) return PERSONAL_ASSISTANT_SETTINGS_PATH
  // WP-2108: 이슈 키가 남아 있어도 이슈 상세로 새지 않게 이슈 분기보다 먼저 본다.
  if (isAiLimitWaitType(n)) return aiLimitWaitPath(n)
  // WP-2361: 이슈 키가 남아 있어도 이슈 상세로 새지 않게 이슈 분기보다 먼저 본다.
  if (isAgentNodeDiskType(n)) return AGENT_NODE_DISK_PATH
  // WP-1686: 이슈 키가 남아 있어도 이슈 상세로 새지 않게 이슈 분기보다 먼저 본다.
  if (isOAuthAppConnectedType(n)) return CONNECTED_APPS_PATH
  // WP-1786: 이슈 분기보다 먼저 — 계정 알림이라 이슈 키가 없다.
  if (isMailSendFailedType(n)) return n.mailDraftId != null ? mailDraftPath(n.mailDraftId) : '/mail'
  // WP-2394: 이슈 분기보다 먼저 — 계정 알림이라 이슈 키가 없다.
  if (isMailTodoDelayedType(n)) return MAIL_TODO_DELAYED_PATH
  // WP-3158: 이슈 키가 남아 있어도 이슈 상세로 새지 않게 이슈 분기보다 먼저 본다.
  // WP-3169: 초안 확인 부탁은 글쓰기 화면으로.
  if (isBoardDraftType(n)) return n.boardPostDraftId != null ? boardDraftPath(n.boardPostDraftId) : '/me/tasks/assigned'
  if (isBoardPostType(n)) return n.boardPostId != null ? boardPostPath(n.boardPostId) : '/me/tasks/assigned'
  // WP-3196: 결재 알림은 이슈 분기보다 먼저 — 종류별 box 를 붙여 그 문서로 연다. 문서 id 가 없으면 기본 동작.
  if (isApprovalType(n)) {
    return n.approvalDocumentId != null
      ? documentPath(n.approvalDocumentId, APPROVAL_BOX[n.type] ?? 'pending')
      : '/me/tasks/assigned'
  }
  if (isWikiShareType(n)) {
    if (n.wikiPageId == null) return '/me/tasks/assigned'
    const base = `/wiki/open/${n.wikiPageId}`
    return n.type === 'WIKI_SHARE_ACCESS_REQUESTED' ? `${base}?share=1` : base
  }
  if (isCalendarType(n)) return n.eventId != null ? calendarEventPath(n.eventId) : '/calendar'
  if (n.projectKey && n.issueNumber != null) {
    // 이슈 챗 알림은 「내 AI 작업」 채팅 링크와 같은 경로 조합(issueChatPath)을 쓴다.
    if (isIssueChatType(n)) return issueChatPath(n.projectKey, n.issueNumber)
    return `/projects/${n.projectKey}/issues/${n.issueNumber}`
  }
  return '/me/tasks/assigned'
}

/** 이슈 상세 미리 받기에 필요한 식별자(WP-2816) — prefetchIssueOnIntent 의 IssueRef 그대로. */
export type NotifIssueTarget = IssueRef

/**
 * 알림을 열면 이슈 화면으로 가는 경우에만 그 이슈 식별자를 돌려준다(WP-2816) — 행에 손이 닿는 시점에 상세·워크플로우를 미리 받는 근거.
 * 이슈 id·프로젝트 키·번호 중 하나라도 없으면 null. 캘린더·노트·계정 알림처럼 이슈 키가 남아 있어도 이동 대상이 이슈가 아닌 알림도 null
 * (notifTarget 이 이슈 상세 경로를 돌려줄 때만 인정해, 이동 규칙이 바뀌어도 어긋나지 않게 한다).
 */
// target: 이미 구한 notifTarget(n) 이 있으면 넘겨 다시 계산하지 않는다(묶음 만들기에서 함께 구함).
export function notifIssueTarget(n: NotificationResponse, target: string = notifTarget(n)): NotifIssueTarget | null {
  if (n.issueId == null || !n.projectKey || n.issueNumber == null) return null
  const base = `/projects/${n.projectKey}/issues/${n.issueNumber}`
  if (target !== base && !target.startsWith(`${base}?`)) return null
  return { projectKey: n.projectKey, number: n.issueNumber, issueId: n.issueId }
}

/** 이슈 정보가 비어 온 알림(서버가 이슈 필드를 null 로 보낸 경우)의 제목 폴백(WP-2782). */
export const NOTIF_FALLBACK_TITLE = '알림'

/** 이슈 제목 — null·undefined·빈 문자열이면 「알림」. 문자열 「null」이 화면·접근 이름에 새지 않게 한다(WP-2782). */
export function issueTitleOrFallback(n: NotificationResponse): string {
  return n.issueTitle || NOTIF_FALLBACK_TITLE
}

/** 행에 표시할 제목 — 캘린더 알림은 일정 제목, 노트 공유 알림은 노트 제목, 개인 비서 연결 해제는 「개인 비서」(WP-1170), 개인 비서 로그인 만료는 예정·만료 라벨(WP-2175), 새 앱 연결은 「앱 연결」(WP-1686), 메일 보내기 실패는 메일 제목(WP-1786), 게시판 새 글은 글 제목(WP-3158), 그 외는 이슈 제목. */
export function notifLabel(n: NotificationResponse): string {
  if (isPersonalAssistantRevokedType(n)) return PERSONAL_ASSISTANT_LABEL
  if (isAssistantLoginExpiryType(n)) return assistantLoginExpiryLabel(n) // WP-2175
  if (isAiLimitWaitType(n)) return AI_LIMIT_WAIT_LABEL // WP-2108
  if (isAgentNodeDiskType(n)) return AGENT_NODE_DISK_LABEL // WP-2361
  if (isOAuthAppConnectedType(n)) return OAUTH_APP_LABEL // WP-1686
  if (isMailSendFailedType(n)) return mailSendFailedLabel(n) // WP-1786
  if (isMailTodoDelayedType(n)) return MAIL_TODO_DELAYED_LABEL // WP-2394
  if (isBoardDraftType(n)) return boardDraftLabel(n)
  if (isBoardPostType(n)) return boardPostLabel(n) // WP-3158
  if (isApprovalType(n)) return approvalLabel(n) // WP-3196
  // 빈 문자열도 폴백한다 — 접근 이름이 「알림 열기: 」로 비지 않게(WP-2782 코드 리뷰).
  if (isWikiShareType(n)) return n.wikiPageTitle || '노트'
  return isCalendarType(n) ? (n.eventTitle || '일정 알림') : issueTitleOrFallback(n)
}

/**
 * "나를 호출한" 알림 판별 — 이슈 챗 멘션·AI 질문(WP-452 전용 유형), 코멘트 멘션(WP-650 전용 유형).
 * COMMENTED 는 넣지 않는다 — WP-650 뒤로 멘션된 사람은 ISSUE_COMMENT_MENTION 을 받고, COMMENTED 는 멘션 없는 담당자·워처 공통 알림이다.
 * 예전 멘션 프록시로 남아 일반 댓글이 「멘션」으로 세지고 「지금 신경 쓸 일」에 올랐다(WP-1092). 받은편지함 구분(notifSection)과 같은 기준.
 * 합성 레이어의 멘션 카운트/주의 필요 필터가 동일 규칙을 공유한다(백엔드 PriorityClassificationScheduler 도 같은 규칙).
 */
export function isMentionLike(n: NotificationResponse): boolean {
  return n.type === 'ISSUE_COMMENT_MENTION' || isIssueChatType(n)
}
