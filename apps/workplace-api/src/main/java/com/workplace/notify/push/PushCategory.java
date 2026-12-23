package com.workplace.notify.push;

import com.workplace.notify.dto.NotificationType;

/**
 * 푸시 페이로드 분류 — 서비스워커가 표시·억제(지금 보고 있는 대화면 숨김)·미리보기 가림을 정하는 단위이며 NotificationType 을 이 넷으로 묶는다. 알림을
 * 받을지는 이 분류가 아니라 알림 설정(NotificationSettingItem)이 정한다(WP-913).
 */
public enum PushCategory {
  DM,
  MENTION,
  ISSUE,
  CALENDAR,
  // 메일 새 알림(WP-1739) — 인박스 NotificationType 이 아니라 메일 수집부가 직접 호출로만 보내는 카테고리.
  MAIL;

  /**
   * 인박스 알림 유형 → 기본 카테고리. 이슈 계열은 ISSUE(워크플로우 되돌림 한도 WP-1985 도 AI_WORK_FAILED 와 같이 ISSUE), 일정 계열은
   * CALENDAR, 이슈 챗·코멘트 멘션은 MENTION. AI_QUESTION 은 기본 ISSUE 이고 그 질문 글에서 멘션된 수신자만 NotificationService
   * 가 MENTION 으로 따로 보낸다(WP-452). MAIL 은 NotificationType 에 없으므로 이 매핑에서는 나오지 않는다 — 메일 새 알림은 직접 호출로만
   * 온다(WP-1739).
   */
  public static PushCategory of(NotificationType type) {
    return switch (type) {
      case ASSIGNED,
          REPORTER_ASSIGNED,
          COMMENTED,
          STATUS_CHANGED,
          PRIORITY_CHANGED,
          AI_QUESTION,
          AI_REVIEW_REQUESTED,
          AI_WORK_FAILED,
          WORKFLOW_VISIT_LIMIT,
          WORKFLOW_TURN,
          WORKFLOW_TURN_REMIND,
          WORKFLOW_TURN_ESCALATE,
          WORKFLOW_UNRESPONSIVE ->
          ISSUE;
      // 게시판 새 글(WP-3158)·필독 다시 알림(WP-3167)·글 초안 확인 부탁(WP-3169)도 노트 공유처럼 MENTION — 그 글을 이미 보고 있으면
      // 서비스워커가 팝업을 생략한다.
      // 노트 공유 알림(WP-579)·개인 비서 연결 회수(WP-1170)·새 앱 연결(WP-1686)·메일 발송 실패(WP-1786)는 「나를 향한」 알림이라
      // MENTION 으로 묶는다. 개인 비서 Gen:iA 로그인 만료 7일 전·만료(WP-2175)·회신 대기 지연(WP-2394)도 같은 성격의 계정 알림이다.
      case ISSUE_CHAT_MENTION,
          ISSUE_COMMENT_MENTION,
          WIKI_SHARED,
          WIKI_SHARE_ACCESS_REQUESTED,
          WIKI_SHARE_ACCESS_APPROVED,
          BOARD_POST_CREATED,
          BOARD_POST_REMINDED,
          BOARD_POST_DRAFT_REVIEW,
          APPROVAL_TURN,
          APPROVAL_REFERENCE,
          APPROVAL_APPROVED,
          APPROVAL_REJECTED,
          APPROVAL_HELD,
          APPROVAL_APPROVER_UNAVAILABLE,
          PERSONAL_ASSISTANT_REVOKED,
          OAUTH_APP_CONNECTED,
          MAIL_SEND_FAILED,
          MAIL_TODO_DELAYED,
          AI_ASSISTANT_LIMIT_WAIT,
          AGENT_NODE_DISK,
          PERSONAL_ASSISTANT_LOGIN_EXPIRING,
          PERSONAL_ASSISTANT_LOGIN_EXPIRED ->
          MENTION;
      case REMINDER,
          CALENDAR_INVITED,
          CALENDAR_RSVP_CHANGED,
          CALENDAR_EVENT_UPDATED,
          CALENDAR_EVENT_CANCELED ->
          CALENDAR;
    };
  }
}
