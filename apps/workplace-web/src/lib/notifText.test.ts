// 인박스 알림 동작 문구(WP-869) — 상태 변경 알림은 새 상태 이름을, 이름이 없으면(구 서버·이전 알림) 기존 문구를 쓴다.
import { describe, expect, it } from 'vitest';

import type { NotificationResponse } from '@/types/notification';

import { notificationAction, PERSONAL_ASSISTANT_REVOKED_NO_ACTOR } from './notifText';

const n = (over: Partial<NotificationResponse>) => ({ type: 'STATUS_CHANGED', ...over }) as NotificationResponse;

describe('notificationAction', () => {
  it('상태 이름이 있으면 받침에 맞는 조사로 그 이름을 보인다', () => {
    expect(notificationAction(n({ statusName: '검토 중' }))).toBe("님이 상태를 '검토 중'으로 변경했습니다");
    expect(notificationAction(n({ statusName: '완료' }))).toBe("님이 상태를 '완료'로 변경했습니다");
    // 받침을 알 수 없는 끝 글자(영문·숫자)는 「(으)로」.
    expect(notificationAction(n({ statusName: 'QA' }))).toBe("님이 상태를 'QA'(으)로 변경했습니다");
  });

  it('상태 이름이 없으면 기존 문구', () => {
    expect(notificationAction(n({ statusName: null }))).toBe('님이 상태를 변경했습니다');
    expect(notificationAction(n({}))).toBe('님이 상태를 변경했습니다');
  });

  it('다른 종류는 종류별 문구 그대로', () => {
    expect(notificationAction(n({ type: 'COMMENTED', statusName: '완료' }))).toBe('님이 코멘트를 남겼습니다');
  });
});

// WP-913 — AI 작업 알림은 서버 푸시와 같은 문구를 쓴다. AI_QUESTION·AI_WORK_FAILED 는 agentWorkState 로 문구를 고른다.
describe('notificationAction — AI 작업 알림 (WP-913)', () => {
  it('검토 요청·실패·거절', () => {
    expect(notificationAction(n({ type: 'AI_REVIEW_REQUESTED', agentWorkState: 'REVIEW' }))).toBe('님이 검토를 요청했습니다');
    expect(notificationAction(n({ type: 'AI_WORK_FAILED', agentWorkState: 'FAILED' }))).toBe('님이 작업에 실패했습니다');
    expect(notificationAction(n({ type: 'AI_WORK_FAILED', agentWorkState: 'REJECTED' }))).toBe('님이 작업을 거절했습니다');
  });

  it('실패 알림의 상태가 없거나 모르는 값이면 실패 문구', () => {
    expect(notificationAction(n({ type: 'AI_WORK_FAILED', agentWorkState: null }))).toBe('님이 작업에 실패했습니다');
    expect(notificationAction(n({ type: 'AI_WORK_FAILED' }))).toBe('님이 작업에 실패했습니다');
    expect(notificationAction(n({ type: 'AI_WORK_FAILED', agentWorkState: 'WHATEVER' }))).toBe('님이 작업에 실패했습니다');
  });

  it('AI 질문은 상태별 문구, 상태가 없으면 기존 문구', () => {
    expect(notificationAction(n({ type: 'AI_QUESTION', agentWorkState: null }))).toBe('님이 이슈 챗에서 질문했습니다');
    expect(notificationAction(n({ type: 'AI_QUESTION' }))).toBe('님이 이슈 챗에서 질문했습니다');
    expect(notificationAction(n({ type: 'AI_QUESTION', agentWorkState: 'INPUT_REQUIRED' }))).toBe('님이 답변을 기다리고 있습니다');
    expect(notificationAction(n({ type: 'AI_QUESTION', agentWorkState: 'AUTH_REQUIRED' }))).toBe('님이 권한이 필요하다고 알렸습니다');
    expect(notificationAction(n({ type: 'AI_QUESTION', agentWorkState: 'BLOCKED' }))).toBe('님이 작업이 차단됐다고 알렸습니다');
  });

  it('다른 종류는 상태가 있어도 종류별 문구', () => {
    expect(notificationAction(n({ type: 'COMMENTED', agentWorkState: 'BLOCKED' }))).toBe('님이 코멘트를 남겼습니다');
    // 종류에 맞지 않는 상태는 종류 문구 그대로(다른 종류의 상태 문구를 빌려 쓰지 않는다).
    expect(notificationAction(n({ type: 'AI_WORK_FAILED', agentWorkState: 'BLOCKED' }))).toBe('님이 작업에 실패했습니다');
    expect(notificationAction(n({ type: 'AI_REVIEW_REQUESTED', agentWorkState: 'REJECTED' }))).toBe('님이 검토를 요청했습니다');
  });
});

// WP-2267 — 사람 노드 차례 시작 알림 문구.
describe('notificationAction — 워크플로우 차례 (WP-2267)', () => {
  it('차례 시작 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_TURN' }))).toBe('워크플로우 차례가 됐습니다');
  });
});

// WP-1987 — 워크플로우 차례 타이머: 행위자 없는 독립 문구, 서버 푸시와 같은 글자.
describe('notificationAction — 워크플로우 차례 타이머 (WP-1987)', () => {
  it('다시 알림·관리자 알림 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_TURN_REMIND' }))).toBe('워크플로우 차례가 오래 기다리고 있습니다');
    expect(notificationAction(n({ type: 'WORKFLOW_TURN_ESCALATE' }))).toBe('워크플로우 단계가 오래 멈춰 있습니다 — 관리자 확인이 필요합니다');
  });
});

// WP-2249 — 담당 AI 반응 없음 멈춤: 행위자 없는 독립 문구, 서버 푸시와 같은 글자.
describe('notificationAction — 담당 AI 반응 없음 (WP-2249)', () => {
  it('조치 필요 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_UNRESPONSIVE' }))).toBe('조치 필요 — 담당 AI 반응 없음');
  });

  // WP-3035 — 오프라인 2시간 멈춤: 서버가 알림 행 agentWorkState 에 OFFLINE 을 싣는다. 그 밖의 까닭은 기존 문구.
  it('까닭이 OFFLINE 이면 「담당 AI 오프라인」 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: 'OFFLINE' }))).toBe('조치 필요 — 담당 AI 오프라인');
  });
  it('OFFLINE 이 아닌 값·없음은 반응 없음 문구 그대로', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: 'WORKING' }))).toBe('조치 필요 — 담당 AI 반응 없음');
    expect(notificationAction(n({ type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: null }))).toBe('조치 필요 — 담당 AI 반응 없음');
  });
  // WP-3243 — 담당 없음 멈춤: agentWorkState 에 UNASSIGNED.
  it('까닭이 UNASSIGNED 이면 「담당 없음」 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_UNRESPONSIVE', agentWorkState: 'UNASSIGNED' }))).toBe('조치 필요 — 담당 없음');
  });
  it('다른 알림 종류의 OFFLINE 은 영향을 주지 않는다', () => {
    expect(notificationAction(n({ type: 'COMMENTED', agentWorkState: 'OFFLINE' }))).toBe('님이 코멘트를 남겼습니다');
  });
});

// WP-1985 — 워크플로우 되돌림 한도: 서버 푸시(PushContentService)와 같은 문구.
describe('notificationAction — 워크플로우 되돌림 한도 (WP-1985)', () => {
  it('행위자 이름 뒤에 붙는 한도 문구', () => {
    expect(notificationAction(n({ type: 'WORKFLOW_VISIT_LIMIT' }))).toBe('님이 넘긴 워크플로우 단계가 되돌림 한도에 이르렀습니다');
  });
});

// WP-1170 — 개인 비서 연결 해제: 행위자(관리자) 이름 뒤에 붙는 문구와, 행위자 없는(일회성 정리) 문구.
describe('개인 비서 연결 해제 문구 (WP-1170)', () => {
  it('행위자가 있으면 이름 뒤에 붙는 해제 문구', () => {
    expect(notificationAction(n({ type: 'PERSONAL_ASSISTANT_REVOKED', actorName: '김관리' }))).toBe(
      '님이 내 개인 비서의 AI 연결을 해제했습니다 — 다시 연결해 주세요',
    );
  });

  it('행위자 없는 문구는 주어 없이 해제됐다고 알린다', () => {
    expect(PERSONAL_ASSISTANT_REVOKED_NO_ACTOR).toBe('내 개인 비서의 AI 연결이 해제됐습니다 — 다시 연결해 주세요');
  });
});

// WP-1686 — 새 앱 연결: 행위자 없는 알림이라 종류 라벨만 있으면 된다(앱 이름은 InboxList 가 message 로 붙인다).
describe('새 앱 연결 문구 (WP-1686)', () => {
  it('종류 라벨은 「새 앱 연결」', () => {
    expect(notificationAction(n({ type: 'OAUTH_APP_CONNECTED' }))).toBe('새 앱 연결');
  });
});

// WP-1786 — 메일 보내기 실패: 행위자 없는 알림. 결과를 모르는 변형(mailSendUnknown)은 보낸편지함을 확인하라고 한다(서버 푸시와 같은 뜻).
describe('메일 보내기 실패 문구 (WP-1786)', () => {
  it('보내지 못했으면 「메일을 보내지 못함」', () => {
    expect(notificationAction(n({ type: 'MAIL_SEND_FAILED', mailSendUnknown: false }))).toBe('메일을 보내지 못함');
    expect(notificationAction(n({ type: 'MAIL_SEND_FAILED' }))).toBe('메일을 보내지 못함');
  });

  it('보냈는지 모르면 「보냈는지 확인하지 못함 — 보낸편지함을 확인해 주세요」', () => {
    expect(notificationAction(n({ type: 'MAIL_SEND_FAILED', mailSendUnknown: true }))).toBe(
      '보냈는지 확인하지 못함 — 보낸편지함을 확인해 주세요',
    );
  });
});

// WP-2394 — 회신 대기 지연: 행위자 없는 알림이라 종류 라벨만 있으면 된다(할 일 제목은 InboxList 가 message 로 아래 줄에).
describe('회신 대기 지연 문구 (WP-2394)', () => {
  it('종류 라벨은 「회신 대기 지연」', () => {
    expect(notificationAction(n({ type: 'MAIL_TODO_DELAYED' }))).toBe('회신 대기 지연');
  });
});

// WP-2361 — AI 실행 환경 노드 디스크: 종류 라벨만 있으면 된다(본문은 서버 message).
describe('AI 실행 환경 디스크 문구 (WP-2361)', () => {
  it('종류 라벨은 「AI 실행 환경 디스크」', () => {
    expect(notificationAction(n({ type: 'AGENT_NODE_DISK' }))).toBe('AI 실행 환경 디스크');
  });
});

// WP-2108 — 비서 사용 한도 대기: 행위자 없는 완성 문장(message)이 본문이라 종류 라벨만 있으면 된다.
describe('AI 사용 한도 문구 (WP-2108)', () => {
  it('종류 라벨은 「AI 사용 한도」', () => {
    expect(notificationAction(n({ type: 'AI_ASSISTANT_LIMIT_WAIT' }))).toBe('AI 사용 한도');
  });
});

// WP-2367 — 연동(GitLab)이 바꾼 상태 변경: 행위자가 사람이 아니라 「GitLab 연동」이라 「님」 없이 읽힌다.
describe('연동 행위자 문구 (WP-2367)', () => {
  it('actorKind=SYSTEM 이면 「님」을 뺀다', () => {
    expect(
      notificationAction(n({ type: 'STATUS_CHANGED', statusName: '진행 중', actorId: null, actorName: 'GitLab 연동', actorKind: 'SYSTEM' })),
    ).toBe("이 상태를 '진행 중'으로 변경했습니다");
  });

  it('사람·AI 행위자는 그대로 「님이」', () => {
    expect(notificationAction(n({ type: 'STATUS_CHANGED', statusName: '진행 중', actorKind: 'HUMAN' }))).toBe(
      "님이 상태를 '진행 중'으로 변경했습니다",
    );
  });
});

// WP-3158 — 게시판 새 글: 게시판 이름을 넣고, 이름이 없으면 서버 푸시 문구와 같은 기본 문구.
describe('게시판 새 글 문구 (WP-3158)', () => {
  it('게시판 이름을 넣는다', () => {
    expect(notificationAction(n({ type: 'BOARD_POST_CREATED', boardName: '공지' }))).toBe('님이 「공지」에 글을 올렸습니다');
  });

  it('게시판 이름이 없으면 기본 문구', () => {
    expect(notificationAction(n({ type: 'BOARD_POST_CREATED', boardName: null }))).toBe('님이 게시판에 글을 올렸습니다');
    expect(notificationAction(n({ type: 'BOARD_POST_CREATED' }))).toBe('님이 게시판에 글을 올렸습니다');
    // WP-3167 필독 확인 요청 — 서버 푸시와 같은 문구.
    expect(notificationAction(n({ type: 'BOARD_POST_REMINDED', boardName: '공지' }))).toBe('님이 「공지」의 필독 글 확인을 요청했습니다');
    expect(notificationAction(n({ type: 'BOARD_POST_REMINDED' }))).toBe('님이 필독 글 확인을 요청했습니다');
    // WP-3169 초안 확인 부탁 — 서버 푸시와 같은 문구
    expect(notificationAction(n({ type: 'BOARD_POST_DRAFT_REVIEW', boardName: '공지' }))).toBe('님이 「공지」 글 초안 확인을 부탁했습니다');
    expect(notificationAction(n({ type: 'BOARD_POST_DRAFT_REVIEW' }))).toBe('님이 게시판 글 초안 확인을 부탁했습니다');
  });
});

// WP-3196 — 결재 알림 6종 문구(서버 푸시와 같은 문구).
describe('notificationAction — 결재 (WP-3196)', () => {
  it('종류별 문구', () => {
    expect(notificationAction(n({ type: 'APPROVAL_TURN' }))).toBe('결재 차례입니다');
    expect(notificationAction(n({ type: 'APPROVAL_REFERENCE' }))).toBe('참조로 지정됐습니다');
    expect(notificationAction(n({ type: 'APPROVAL_APPROVED' }))).toBe('결재가 완료됐습니다');
    expect(notificationAction(n({ type: 'APPROVAL_REJECTED' }))).toBe('반려됐습니다');
    expect(notificationAction(n({ type: 'APPROVAL_HELD' }))).toBe('보류됐습니다');
    expect(notificationAction(n({ type: 'APPROVAL_APPROVER_UNAVAILABLE' }))).toBe('결재자가 처리할 수 없습니다 — 관리자에게 알리거나, 아직 승인 전이면 회수 뒤 다시 기안해 주세요');
  });
});
