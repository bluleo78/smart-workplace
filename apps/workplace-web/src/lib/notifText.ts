// 인박스 알림 동작 문구 — 행위자 이름 뒤에 붙는 부분(InboxList). 순수 함수라 vitest 로 지킨다(WP-869).
import type { NotificationResponse } from '@/types/notification';

import { ACTION_REQUIRED_LABEL } from './agentWork';
import { isOfflineCause, isUnassignedCause, OFFLINE_LABEL, UNASSIGNED_LABEL } from './suspendReason';
import { directionParticle } from './utils';

/** 회신 대기 지연 알림의 행 제목(WP-2394) — 서버 푸시 제목과 같은 문구. 알림 행 제목(notifTarget)과 동작 문구가 함께 쓴다. */
export const MAIL_TODO_DELAYED_LABEL = '회신 대기 지연';

// 알림 종류별 동작 문구(액터명 뒤에 붙는다).
export const ACTION_LABEL: Record<NotificationResponse['type'], string> = {
  ASSIGNED: '님이 회원님을 배정했습니다',
  REPORTER_ASSIGNED: '님이 회원님을 보고자로 지정했습니다', // WP-944
  COMMENTED: '님이 코멘트를 남겼습니다',
  STATUS_CHANGED: '님이 상태를 변경했습니다',
  PRIORITY_CHANGED: '님이 우선순위를 변경했습니다',
  // REMINDER/CALENDAR_INVITED/CALENDAR_RSVP_CHANGED 는 InboxList 의 별도 분기(isCalendarType)로 렌더.
  REMINDER: '일정 알림',
  CALENDAR_INVITED: '님이 일정에 초대했습니다',
  CALENDAR_RSVP_CHANGED: '님이 참석 응답을 변경했습니다',
  // WP-452 이슈 챗 알림 — 클릭하면 이슈 챗 드로워가 열린 이슈 상세로 간다(notifTarget).
  AI_QUESTION: '님이 이슈 챗에서 질문했습니다',
  ISSUE_CHAT_MENTION: '님이 이슈 챗에서 회원님을 멘션했습니다',
  // WP-650 코멘트 멘션 — 클릭하면 그 이슈 상세로 간다(챗 드로워 없이).
  ISSUE_COMMENT_MENTION: '님이 코멘트에서 회원님을 멘션했습니다',
  // WP-579 노트 공유 알림 — 노트 제목이 들어간 실제 문구는 wikiShareText 가 만든다(이 값은 타입 완결용 기본 문구).
  WIKI_SHARED: '님이 노트를 공유했습니다',
  WIKI_SHARE_ACCESS_REQUESTED: '님이 접근을 요청했습니다',
  WIKI_SHARE_ACCESS_APPROVED: '접근이 승인됐습니다',
  // WP-712 주최자의 일정 변경(시간·장소)·취소 — 일정 제목·시각은 아래 줄에 함께 보인다.
  CALENDAR_EVENT_UPDATED: '님이 일정을 변경했습니다',
  CALENDAR_EVENT_CANCELED: '님이 일정을 취소했습니다',
  // WP-913 AI 위임 작업 알림 — 서버 푸시 문구(PushContentService)와 같다. 실패·거절은 agentWorkState 로 갈린다(notificationAction).
  AI_REVIEW_REQUESTED: '님이 검토를 요청했습니다',
  AI_WORK_FAILED: '님이 작업에 실패했습니다',
  // WP-1170 내 개인 비서 연결 해제 — 행위자(관리자)가 없으면(일회성 정리) InboxList 가 PERSONAL_ASSISTANT_REVOKED_NO_ACTOR 를 쓴다.
  PERSONAL_ASSISTANT_REVOKED: '님이 내 개인 비서의 AI 연결을 해제했습니다 — 다시 연결해 주세요',
  // WP-2175 개인 비서 로그인 만료 예정(7일 전)·만료 — 행위자 없는 계정 알림. 완성 문장은 서버가 message 로 싣고
  // InboxList 가 행위자 접두 없이 그린다. 이 값은 종류 라벨(없는 message 의 폴백·제목 라벨로도 쓰인다).
  PERSONAL_ASSISTANT_LOGIN_EXPIRING: '개인 비서 로그인 만료 예정',
  PERSONAL_ASSISTANT_LOGIN_EXPIRED: '개인 비서 로그인 만료',
  // WP-2108 비서·작업 AI 계정 사용 한도 대기 — 완성 문장은 message 가 싣는다(InboxList 가 행위자 접두 없이 그린다). 이 값은 종류 라벨.
  AI_ASSISTANT_LIMIT_WAIT: 'AI 사용 한도',
  // WP-2361 AI 실행 환경 노드 디스크 — 완성 문장은 message 가 싣는다(InboxList 가 행위자 접두 없이 그린다). 이 값은 종류 라벨.
  AGENT_NODE_DISK: 'AI 실행 환경 디스크',
  // WP-1686 새 앱 연결 — 행위자가 없어 이름 뒤에 붙지 않는다. InboxList 가 「새 앱 연결 — {앱 이름}」으로 그린다.
  OAUTH_APP_CONNECTED: '새 앱 연결',
  // WP-1786 메일 보내기 실패 — 행위자 없는 알림. 결과를 모르는 변형은 notificationAction 이 MAIL_SEND_UNKNOWN 으로 바꾼다. 메일 제목은 InboxList 가 아래 줄에.
  MAIL_SEND_FAILED: '메일을 보내지 못함',
  // WP-2394 회신 대기 지연 — 행위자 없는 알림. InboxList 가 이 문구와 아래 줄에 제안 제목(message)을 그린다. 서버 푸시 제목과 같은 문구.
  MAIL_TODO_DELAYED: MAIL_TODO_DELAYED_LABEL,
  // WP-1985 워크플로우 되돌림 한도 — 행위자는 그 노드로 다시 넘긴 사람. 노드 종류를 알림에 싣지 않아 모든 노드에 맞는 한 문구. 서버 푸시(PushContentService)와 같은 문구.
  WORKFLOW_VISIT_LIMIT: '님이 넘긴 워크플로우 단계가 되돌림 한도에 이르렀습니다',
  // WP-2267 사람 노드에 들어감 — 서버 푸시(PushContentService)와 같은 문구.
  WORKFLOW_TURN: '워크플로우 차례가 됐습니다',
  // WP-1987 워크플로우 차례 타이머 — 행위자 없는 알림이라 이름 접두 없이 독립 문구. 서버 푸시(PushContentService)와 같은 문구.
  WORKFLOW_TURN_REMIND: '워크플로우 차례가 오래 기다리고 있습니다',
  WORKFLOW_TURN_ESCALATE: '워크플로우 단계가 오래 멈춰 있습니다 — 관리자 확인이 필요합니다',
  // WP-2249 담당 AI 반응 없음으로 실행이 멈춤 — 행위자 없는 독립 문구. 서버 푸시(PushContentService)와 같은 문구.
  WORKFLOW_UNRESPONSIVE: '조치 필요 — 담당 AI 반응 없음',
  // WP-3158 게시판 새 글 — 게시판 이름이 있으면 notificationAction 이 넣는다. 이 값은 이름이 없을 때의 문구.
  BOARD_POST_CREATED: '님이 게시판에 글을 올렸습니다',
  // WP-3167 필독 확인 요청 — 게시판 이름이 있으면 서버 푸시와 같은 문구.
  BOARD_POST_REMINDED: '님이 필독 글 확인을 요청했습니다',
  // WP-3169 글 초안 확인 부탁
  BOARD_POST_DRAFT_REVIEW: '님이 게시판 글 초안 확인을 부탁했습니다',
  // WP-3196 결재 — 행위자 접두 없는 독립 문구(서버 푸시와 같은 문구). InboxList 가 이름 없이 그린다.
  APPROVAL_TURN: '결재 차례입니다',
  APPROVAL_REFERENCE: '참조로 지정됐습니다',
  APPROVAL_APPROVED: '결재가 완료됐습니다',
  APPROVAL_REJECTED: '반려됐습니다',
  APPROVAL_HELD: '보류됐습니다',
  APPROVAL_APPROVER_UNAVAILABLE: '결재자가 처리할 수 없습니다 — 관리자에게 알리거나, 아직 승인 전이면 회수 뒤 다시 기안해 주세요',
};

// WP-3035 오프라인 2시간으로 멈춘 알림 — 서버가 알림 행 agentWorkState 에 OFFLINE 을 싣는다. 서버 푸시(PushContentService)와 같은 문구.
const WORKFLOW_UNRESPONSIVE_OFFLINE = `${ACTION_REQUIRED_LABEL} — ${OFFLINE_LABEL}`;

// WP-3243 담당 없음으로 멈춘 알림 — 서버가 알림 행 agentWorkState 에 UNASSIGNED 를 싣는다. 서버 푸시와 같은 문구.
const WORKFLOW_UNRESPONSIVE_UNASSIGNED = `${ACTION_REQUIRED_LABEL} — ${UNASSIGNED_LABEL}`;

// 메일 보내기 실패 중 결과를 모르는 변형(WP-1786, mailSendUnknown) — 보내다 멈춰 나갔는지 모르니 보낸편지함을 보게 한다.
export const MAIL_SEND_UNKNOWN = '보냈는지 확인하지 못함 — 보낸편지함을 확인해 주세요';

// 행위자 없는 개인 비서 연결 해제 문구(WP-1170) — 일회성 정리가 해제해 actor 가 null 인 알림.
export const PERSONAL_ASSISTANT_REVOKED_NO_ACTOR = '내 개인 비서의 AI 연결이 해제됐습니다 — 다시 연결해 주세요';

// message 가 없을 때의 AI 사용 한도 알림 본문(WP-2108) — 서버는 늘 완성 문장을 싣지만 구 데이터·누락에 대비한다.
export const AI_LIMIT_WAIT_FALLBACK = 'AI 비서가 사용 한도에 걸렸습니다';

// AI 작업 상태 → 문구(WP-913) — 종류 기본 문구(ACTION_LABEL)와 다른 상태만 둔다. 검토 대기(REVIEW)·실패(FAILED)·모르는 상태·상태 없음은
// 종류 문구로 떨어진다(AI 질문은 「이슈 챗에서 질문」, 실패 알림은 「작업에 실패」). 서버 PushContentService 의 같은 이름 표와 같다.
const AGENT_WORK_STATE_LABEL: Partial<Record<string, string>> = {
  REJECTED: '님이 작업을 거절했습니다',
  INPUT_REQUIRED: '님이 답변을 기다리고 있습니다',
  AUTH_REQUIRED: '님이 권한이 필요하다고 알렸습니다',
  BLOCKED: '님이 작업이 차단됐다고 알렸습니다',
};

// 종류별로 상태 문구를 쓰는 상태 — 표에 없는 종류·상태 조합(검토 요청 전부, 실패의 FAILED·모르는 상태, 다른 종류)은 종류 문구 그대로.
// 엇갈린 조합(실패 알림에 BLOCKED 등)이 다른 종류의 문구를 빌려 쓰지 않게 막는다. 서버 PushContentService.STATE_LABEL_ALLOWED 와 같다.
const STATE_LABEL_ALLOWED: Partial<Record<NotificationResponse['type'], readonly string[]>> = {
  AI_WORK_FAILED: ['REJECTED'],
  AI_QUESTION: ['INPUT_REQUIRED', 'AUTH_REQUIRED', 'BLOCKED'],
};

/**
 * 이슈 알림 동작 문구 — 상태 변경이고 서버가 새 상태 이름(statusName)을 실었으면 「님이 상태를 '검토 중'으로 변경했습니다」,
 * 아니면(구 서버·이전 알림·다른 종류) 종류별 기본 문구. 조사는 이름 끝 글자 받침으로 고르고, 알 수 없으면 「(으)로」.
 * AI 작업 알림(WP-913)은 agentWorkState 로 문구를 고른다(AGENT_WORK_STATE_LABEL, 없으면 종류 문구). 서버 푸시와 같은 문구여야
 * 같은 알림이 화면마다 다르게 읽히지 않는다.
 */
export function notificationAction(n: NotificationResponse): string {
  const action = notificationActionWithNim(n);
  // 연동(GitLab 등)이 바꾼 알림(WP-2367)은 행위자가 사람이 아니라 actorKind=SYSTEM 이다 — 「GitLab 연동님이」가 아니라
  // 「GitLab 연동이」로 읽히게 맨 앞의 「님」을 뺀다. 서버 푸시(PushContentService)와 같은 규칙.
  return n.actorKind === 'SYSTEM' ? action.replace(/^님/, '') : action;
}

/** 행위자 이름 뒤에 붙는 문구(「님이 …」 꼴) — 행위자 종류에 따른 「님」 처리는 notificationAction 이 한다. */
function notificationActionWithNim(n: NotificationResponse): string {
  // WP-1786: 메일 보내기 실패는 변형(mailSendUnknown)으로 문구를 고른다 — 서버 푸시(PushContentService)와 같은 뜻.
  if (n.type === 'MAIL_SEND_FAILED' && n.mailSendUnknown) return MAIL_SEND_UNKNOWN;
  if (n.type === 'STATUS_CHANGED' && n.statusName) {
    return `님이 상태를 '${n.statusName}'${directionParticle(n.statusName)} 변경했습니다`;
  }
  // WP-3158: 게시판 새 글은 게시판 이름을 넣는다 — 서버 푸시(PushContentService)와 같은 문구.
  if (n.type === 'BOARD_POST_CREATED' && n.boardName) return `님이 「${n.boardName}」에 글을 올렸습니다`;
  if (n.type === 'BOARD_POST_REMINDED' && n.boardName) return `님이 「${n.boardName}」의 필독 글 확인을 요청했습니다`;
  if (n.type === 'BOARD_POST_DRAFT_REVIEW' && n.boardName) return `님이 「${n.boardName}」 글 초안 확인을 부탁했습니다`;
  // WP-3035: 담당 AI 반응 없음 멈춤은 까닭이 OFFLINE 이면 「오프라인」 문구 — 알림 종류는 그대로라 agentWorkState 로만 가른다.
  if (n.type === 'WORKFLOW_UNRESPONSIVE' && isOfflineCause(n.agentWorkState)) return WORKFLOW_UNRESPONSIVE_OFFLINE;
  if (n.type === 'WORKFLOW_UNRESPONSIVE' && isUnassignedCause(n.agentWorkState)) return WORKFLOW_UNRESPONSIVE_UNASSIGNED;
  const state = n.agentWorkState;
  const byState = state && STATE_LABEL_ALLOWED[n.type]?.includes(state) ? AGENT_WORK_STATE_LABEL[state] : undefined;
  return byState ?? ACTION_LABEL[n.type];
}
