import type { TurnKind } from "./approval";

// 백엔드 NotificationResponse 와 1:1 매칭.
export interface NotificationResponse {
  id: number;
  type:
    | "ASSIGNED"
    // WP-944: 이슈 보고자로 지정됨.
    | "REPORTER_ASSIGNED"
    | "COMMENTED"
    | "STATUS_CHANGED"
    | "PRIORITY_CHANGED"
    | "REMINDER"
    | "CALENDAR_INVITED"
    | "CALENDAR_RSVP_CHANGED"
    // WP-452: 이슈 챗 알림 — AI 가 답변 필요 질문을 올림 / 이슈 챗 글에서 나를 멘션.
    | "AI_QUESTION"
    | "ISSUE_CHAT_MENTION"
    // WP-650: 이슈 코멘트에서 나를 멘션.
    | "ISSUE_COMMENT_MENTION"
    // WP-579: 노트 공유 알림 — 공유받음 / 접근 요청(공유한 사람) / 접근 승인(요청자). wikiPageId 를 채운다.
    | "WIKI_SHARED"
    | "WIKI_SHARE_ACCESS_REQUESTED"
    | "WIKI_SHARE_ACCESS_APPROVED"
    // WP-712: 주최자가 일정 시간·장소를 바꿈 / 일정을 지움 — 참석자 수신. 취소는 eventId 없이 제목·원래 시각만.
    | "CALENDAR_EVENT_UPDATED"
    | "CALENDAR_EVENT_CANCELED"
    // WP-913: AI 위임 작업이 검토를 요청함(REVIEW) / 실패·거절함(FAILED·REJECTED) — AI 를 맡긴 사람(AI 담당 행의 assigned_by) 1명이 받는다.
    // 그 사람이 AI 이거나 이슈를 더 이상 볼 수 없으면 보고자가 받는다(보고자도 같으면 안 보냄). 이슈 상세로 연다.
    | "AI_REVIEW_REQUESTED"
    | "AI_WORK_FAILED"
    // WP-1170: 다른 사람(관리자)이 내 개인 비서의 AI 연결을 해제함 — 비서 주인이 받는다. 일회성 정리가 해제한 경우 actor 가 null.
    // 이슈·일정·노트 id 없이 온다. 클릭하면 다시 연결할 내 비서 설정(/settings/assistant)으로 간다.
    | "PERSONAL_ASSISTANT_REVOKED"
    // WP-2175: 개인 비서 Gen:iA 로그인이 만료 시각 7일 전 — 자격증명 주인(본인)이 받는다. 행위자 없음(actorId null),
    // 이슈·일정·노트 id 없이 온다. 본문은 message(서버가 만든 완성 문장, 만료일 포함). 클릭하면 다시 로그인할 내 비서 설정(/settings/assistant)으로 간다.
    | "PERSONAL_ASSISTANT_LOGIN_EXPIRING"
    // WP-2175: 개인 비서 Gen:iA 로그인 만료 — 위와 같은 알림, 만료 시점에 1회. 받는 사람·없는 필드·이동 주소는 같고 문구만 다르다.
    | "PERSONAL_ASSISTANT_LOGIN_EXPIRED"
    // WP-2108: 비서(개인·공통)나 작업 AI 계정이 사용 한도에 걸려 대기에 들어감 — 주인(개인)·관리자(공통·계정)가 한 번 받는다. 이슈·일정·노트 id 없이 온다.
    // statusName 이 범위(PERSONAL_ASSISTANT/WORKSPACE_ASSISTANT/AGENT_ACCOUNT), actorId 가 비서 AGENT(계정 범위는 null), message 가 완성 문장.
    | "AI_ASSISTANT_LIMIT_WAIT"
    // WP-2361: AI 실행 환경 노드 디스크가 기준을 넘음 — 워크스페이스 관리자가 받는 행위자 없는 시스템 알림. 이슈·일정·노트 id 없이 온다.
    // message 가 서버가 만든 완성 문장(위치·노드·사용률·남은 용량). 클릭하면 AI 실행 환경 화면(/settings/agents/locations)으로 간다.
    | "AGENT_NODE_DISK"
    // WP-1686: 내 계정에 새 앱(OAuth 클라이언트, 예: Claude 커넥터)이 연결됨 — 본인이 받는다. 행위자 없음(actorId null),
    // 이슈·일정·노트 id 없이 온다. 앱 이름은 message. 클릭하면 끊을 수 있는 설정 › API 토큰의 「연결된 앱」 절
    // (/settings/tokens#connected-apps, WP-1687)로 간다.
    | "OAUTH_APP_CONNECTED"
    // WP-1786: 보내기 대기열에 올린 내 메일을 보내지 못함(mailSendUnknown=false) / 보내다 멈춰 결과를 모름(true) — 본인이 받는다.
    // 행위자·이슈·일정·노트 id 없이 온다. 메일 제목은 message(없으면 null), 그 임시보관은 mailDraftId. 클릭하면 그 임시보관을 쓰기 창으로 연다.
    | "MAIL_SEND_FAILED"
    // WP-2394: 이슈로 담은 회신 대기 할 일이 3영업일 동안 답을 받지 못함 — 할 일 주인(본인)이 제안당 한 번 받는다. 행위자·이슈·일정·노트 id 없이 온다.
    // 제안 제목(기다리는 다음 행동)은 message. 클릭하면 할 일 화면의 「담은 할 일」 탭(/mail?folder=todos&tab=accepted)으로 간다.
    | "MAIL_TODO_DELAYED"
    // WP-1985: 워크플로우 실행이 한 노드에 되돌림이 아닌 방문으로 maxVisits 번 이상 들어감 — 이동은 그대로 되고 프로젝트의 활성 사람 OWNER
    // (그 노드로 넘긴 행위자 제외)가 받는다. 설정은 AI 「실패」 줄과 같다. 이슈 상세로 연다.
    | "WORKFLOW_VISIT_LIMIT"
    // WP-1987: 워크플로우 노드가 오래 기다림 — 행위자 없는 시스템 알림. REMIND 는 담당자, ESCALATE 는 프로젝트 관리자(OWNER)가 받는다. 이슈 상세로 연다.
    // WP-2267: 사람 노드에 들어가 노드 담당에게 가는 「차례 시작」 알림 — 행위자 없는 시스템 알림. 이슈 상세로 연다.
    | "WORKFLOW_TURN"
    | "WORKFLOW_TURN_REMIND"
    | "WORKFLOW_TURN_ESCALATE"
    // WP-2249: 워크플로우 담당 AI 가 오래 반응하지 않아 실행이 조치 필요(SUSPENDED)로 멈춤 — 행위자 없는 시스템 알림.
    // 이슈 담당 사람과 프로젝트 관리자(OWNER)가 받는다. 설정은 AI 「실패」 줄과 같다. 이슈 상세로 연다.
    | "WORKFLOW_UNRESPONSIVE"
    // WP-3158: 게시판에 새 글 — 범위 안 사람이 받는다. 이슈·일정·노트 id 없이 boardPost*·board* 만 채운다. 누르면 그 글로 간다.
    | "BOARD_POST_CREATED"
    | "BOARD_POST_REMINDED" // WP-3167 필독 확인 요청
    // WP-3169: AI 가 만든 글 초안을 확인해 달라는 부탁 — boardPostDraftId 와 board* 를 채운다. 누르면 글쓰기 화면으로 간다.
    | "BOARD_POST_DRAFT_REVIEW"
    // WP-3196: 전자결재 알림 6종 — 이슈·일정·노트 id 없이 approval* 만 채운다. 누르면 그 문서로 간다.
    | "APPROVAL_TURN"
    | "APPROVAL_REFERENCE"
    | "APPROVAL_APPROVED"
    | "APPROVAL_REJECTED"
    | "APPROVAL_HELD"
    | "APPROVAL_APPROVER_UNAVAILABLE";
  actorId: number | null;
  actorName: string | null;
  actorKind: string | null; // 'HUMAN' | 'AGENT' | 'SYSTEM'(연동이 바꾼 알림, WP-2367) | null
  issueId: number;
  projectKey: string;
  issueNumber: number;
  issueTitle: string;
  commentId: number | null;
  // 일정 알림(REMINDER·CALENDAR_*) 전용 — 일정 알림 정보 (이슈 #110, #489). 그 외 타입에선 null.
  // 변경·취소 알림(WP-712)은 알림 때의 제목·시각이고, 취소면 eventId 가 null(지운 일정)이다.
  eventId: number | null;
  eventTitle: string | null;
  eventStartsAt: string | null;
  // WP-579 노트 공유 알림 전용 — 그 외 타입에선 null. 이전 서버(롤링 배포 중)가 필드를 안 보내도 안전하도록 optional.
  wikiPageId?: number | null;
  wikiPageTitle?: string | null;
  message?: string | null; // 공유한 사람이 덧붙인 메시지(WIKI_SHARED) / 연결된 앱 이름(OAUTH_APP_CONNECTED, WP-1686)
  // WP-3158 게시판 알림(BOARD_POST_CREATED·BOARD_POST_REMINDED) 전용 — 그 외 유형은 null, 구 서버(롤링 배포 중)면 없다.
  boardPostId?: number | null;
  boardPostTitle?: string | null;
  boardId?: number | null;
  boardName?: string | null;
  // WP-3169 초안 확인 부탁(BOARD_POST_DRAFT_REVIEW) 전용 — 가리키는 초안 id. 이때 boardPostTitle·board* 는 초안의 값이다.
  boardPostDraftId?: number | null;
  // WP-3196 결재 알림 전용 — 그 외 유형은 null, 구 서버(롤링 배포 중)면 없다.
  // approvalTurnKind: TURN 알림이고 받는 사람이 지금 그 단계 차례일 때만 채워진다(바로 처리 단추의 근거).
  approvalDocumentId?: number | null;
  approvalTitle?: string | null;
  approvalDocNumber?: string | null;
  approvalTurnKind?: TurnKind | null;
  // approverUnavailable: 처리 불가 알림의 문서가 지금도 그 차례에 멈춰 있을 때만 true(완료·회수·결재자 복귀 뒤에는 false).
  approverUnavailable?: boolean;
  // STATUS_CHANGED 알림의 새 상태 이름(WP-869) — 이름을 남기기 전 알림·그 외 유형·구 서버면 없다(기존 문구로 폴백).
  statusName?: string | null;
  // AI 작업 알림의 작업 상태(WP-913) — AI_QUESTION(INPUT_REQUIRED·AUTH_REQUIRED·BLOCKED)·AI_WORK_FAILED(FAILED·REJECTED)·
  // AI_REVIEW_REQUESTED(REVIEW) 가 문구를 고르는 데 쓴다. 이슈 챗 질문·그 외 유형·구 서버(롤링 배포 중)면 없다(기본 문구로 폴백).
  agentWorkState?: string | null;
  // 메일 보내기 실패 알림(MAIL_SEND_FAILED, WP-1786) 전용 — 가리키는 임시보관 id(그 뒤 지워졌을 수 있다). 그 외 유형·구 서버면 없다.
  mailDraftId?: number | null;
  // 메일 보내기 실패 알림의 변형 — true 면 「보냈는지 확인하지 못함」, false·없음이면 「메일을 보내지 못함」.
  mailSendUnknown?: boolean;
  read: boolean;
  createdAt: string;
  // WP-2373: 보관함 행의 보관 시각(ISO-8601) — 보관함 다음 쪽 커서의 시각으로 쓴다. 보관 안 된 목록 행·구 서버(롤링 배포 중)면 없다
  // (그러면 보관함도 커서 없이 offset 으로만 다음 쪽을 받는다). 서버가 준 문자열을 Date 로 바꾸지 않고 그대로 되돌려 보낸다.
  archivedAt?: string | null;
}
