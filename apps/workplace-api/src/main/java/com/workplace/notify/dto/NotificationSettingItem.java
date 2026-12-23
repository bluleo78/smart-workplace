package com.workplace.notify.dto;

import static com.workplace.notify.dto.NotificationApp.AI;
import static com.workplace.notify.dto.NotificationApp.APPROVAL;
import static com.workplace.notify.dto.NotificationApp.BOARD;
import static com.workplace.notify.dto.NotificationApp.CALENDAR;
import static com.workplace.notify.dto.NotificationApp.CHAT;
import static com.workplace.notify.dto.NotificationApp.ISSUE;
import static com.workplace.notify.dto.NotificationApp.WIKI;

/**
 * 알림 설정의 한 줄(알림 종류 하나) — 선언 순서가 설정 화면의 줄 순서다. 각 줄은 「사람이」·「AI가」 두 칸을 가지며, 칸의 기본값은 이 상수가 정한다(DB 에는
 * 사용자가 바꾼 값만 저장 — 기본값을 바꾸면 손대지 않은 사용자에게 바로 반영). 생성자의 기본값이 {@code null} 이면 그 칸은 없다(화면에 「–」, 예: AI 작업
 * 알림의 「사람이」, 리마인더의 「AI가」). 기본값은 스펙 §4 표 그대로다.
 */
public enum NotificationSettingItem {
  ISSUE_ASSIGNED(ISSUE, true, false),
  ISSUE_COMMENTED(ISSUE, true, false),
  ISSUE_STATUS_CHANGED(ISSUE, false, false),
  ISSUE_PRIORITY_CHANGED(ISSUE, false, false),
  ISSUE_MENTIONED(ISSUE, true, true),
  ISSUE_AI_NEEDS_INPUT(ISSUE, null, true), // 질문·권한 필요·차단됨 — 「사람이 손대야 AI 가 계속한다」 하나로 묶음
  ISSUE_AI_REVIEW_REQUESTED(ISSUE, null, true),
  ISSUE_AI_FAILED(ISSUE, null, true), // 실패·거절
  CHAT_DM(CHAT, true, true),
  CHAT_CHANNEL_MENTION(CHAT, true, true),
  CALENDAR_INVITED(CALENDAR, true, true),
  CALENDAR_EVENT_UPDATED(CALENDAR, true, true),
  CALENDAR_EVENT_CANCELED(CALENDAR, true, true),
  CALENDAR_RSVP_CHANGED(CALENDAR, true, true),
  CALENDAR_REMINDER(CALENDAR, true, null), // 행위자 없음 → 「사람이」 한 칸
  WIKI_SHARED(WIKI, true, true),
  WIKI_ACCESS_REQUESTED(WIKI, true, true),
  WIKI_ACCESS_APPROVED(WIKI, true, true),
  BOARD_NEW_POST(BOARD, true, true), // 게시판 새 글(WP-3158)
  BOARD_MUST_READ_REMINDER(BOARD, true, true), // 필독 글 확인 요청(WP-3167)
  BOARD_DRAFT_REVIEW(BOARD, true, true), // 게시판 글 초안 확인 부탁(WP-3169)
  // 결재(WP-3196) — AI 는 결재선에 들어가지 않아 행위자가 늘 사람(처리 불가는 행위자 없음)이라 「AI가」 칸이 없다.
  APPROVAL_TURN(APPROVAL, true, null),
  APPROVAL_REFERENCE(APPROVAL, true, null),
  APPROVAL_RESULT(APPROVAL, true, null),
  APPROVAL_APPROVER_UNAVAILABLE(APPROVAL, true, null),
  // AI 사용 한도 대기 알림(WP-2236) — 「AI가」 칸만 있고 기본 켬(관리자 전용 줄은 서비스가 따로 가린다).
  AI_LIMIT_PERSONAL(AI, null, true), // 내 개인 비서가 한도에 걸려 쉼
  AI_LIMIT_MANAGED(AI, null, true), // 워크스페이스 AI 계정·공통 비서가 한도에 걸려 쉼
  // AI 실행 환경 노드 디스크 압박(WP-2361) — 행위자 없는 시스템 알림이라 「사람이」 칸만, 기본 켬. 관리자 전용 줄.
  AGENT_NODE_DISK(AI, true, null);

  private final NotificationApp app;
  private final Boolean humanDefault; // null = 「사람이」 칸 없음
  private final Boolean agentDefault; // null = 「AI가」 칸 없음

  NotificationSettingItem(NotificationApp app, Boolean humanDefault, Boolean agentDefault) {
    this.app = app;
    this.humanDefault = humanDefault;
    this.agentDefault = agentDefault;
  }

  /** 이 줄이 속한 앱(앱 전체 스위치 판정용). */
  public NotificationApp app() {
    return app;
  }

  /**
   * 현재 워크스페이스의 활성 관리자에게만 보이고 바꿀 수 있는 줄인지(WP-2236) — 받는 사람이 관리자뿐인 알림이라 관리자가 아니면 줄이 헷갈린다. 판정은
   * NotificationSettingService 가 조회·수정 모두 이 값 하나로 한다.
   */
  public boolean adminOnly() {
    return this == AI_LIMIT_MANAGED || this == AGENT_NODE_DISK;
  }

  /** 그 행위자 열에 칸이 있는지. */
  public boolean has(NotificationActor actor) {
    return defaultOrNull(actor) != null;
  }

  /** 그 칸의 기본값. 칸이 없으면 호출 오류라 {@link IllegalArgumentException}. */
  public boolean defaultFor(NotificationActor actor) {
    Boolean d = defaultOrNull(actor);
    if (d == null) throw new IllegalArgumentException(name() + " 에는 " + actor + " 칸이 없다");
    return d;
  }

  /**
   * 실제 행위자로 판정할 칸. 그 칸이 있으면 그대로, 없으면 하나뿐인 칸으로 보낸다 — 예: AI 전용 항목을 사람이 일으키면(사람 명의 AI 쓰기) 「AI가」 칸,
   * 리마인더에 행위자가 AGENT 로 잡혀도 「사람이」 칸. 칸 없는 쪽의 설정이 없어 알림이 판정 불가가 되는 일을 막는다.
   */
  public NotificationActor column(NotificationActor actual) {
    if (has(actual)) return actual;
    return actual == NotificationActor.HUMAN ? NotificationActor.AGENT : NotificationActor.HUMAN;
  }

  private Boolean defaultOrNull(NotificationActor actor) {
    return actor == NotificationActor.HUMAN ? humanDefault : agentDefault;
  }

  /**
   * 알림 종류 → 설정 줄. default 없는 switch 라 {@link NotificationType} 에 값을 더하면 여기서 컴파일 오류가 나 매핑 누락을 막는다.
   * 멘션 두 종류(코멘트·이슈 챗)는 「나를 멘션」 한 줄로 모은다.
   */
  public static NotificationSettingItem of(NotificationType type) {
    return switch (type) {
      // 보고자로 지정됨(WP-944)도 「나에게 맡겨진 이슈」라 같은 줄로 받는다.
      case ASSIGNED, REPORTER_ASSIGNED -> ISSUE_ASSIGNED;
      // 워크플로우 차례 타이머 알림(WP-1987) — 다시 알림은 「나에게 맡겨진 일」이 오래 기다린다는 뜻이라 같은 줄. 행위자가 없어 「사람이」 칸으로 판정된다.
      // 사람 노드에 들어와 내 차례가 됨(WP-2267)도 「나에게 맡겨진 일」이라 같은 줄.
      case WORKFLOW_TURN_REMIND, WORKFLOW_TURN -> ISSUE_ASSIGNED;
      case COMMENTED -> ISSUE_COMMENTED;
      case STATUS_CHANGED -> ISSUE_STATUS_CHANGED;
      case PRIORITY_CHANGED -> ISSUE_PRIORITY_CHANGED;
      case ISSUE_COMMENT_MENTION, ISSUE_CHAT_MENTION -> ISSUE_MENTIONED;
      case AI_QUESTION -> ISSUE_AI_NEEDS_INPUT;
      case AI_REVIEW_REQUESTED -> ISSUE_AI_REVIEW_REQUESTED;
      // 워크플로우 되돌림 한도(WP-1985)도 「AI 에게 넘긴 일이 막혔다」라 실패 줄로 받는다(설계 §10).
      // 워크플로우 단계 멈춤 관리자 알림(WP-1987)도 「단계가 막혀 관리자가 안다」는 같은 뜻이라 실패 줄.
      // 담당 AI 반응 없음 멈춤(WP-2249)도 「AI 에게 넘긴 일이 막혀 조치가 필요하다」라 실패 줄.
      case AI_WORK_FAILED, WORKFLOW_VISIT_LIMIT, WORKFLOW_TURN_ESCALATE, WORKFLOW_UNRESPONSIVE ->
          ISSUE_AI_FAILED;
      case REMINDER -> CALENDAR_REMINDER;
      case CALENDAR_INVITED -> CALENDAR_INVITED;
      case CALENDAR_RSVP_CHANGED -> CALENDAR_RSVP_CHANGED;
      case CALENDAR_EVENT_UPDATED -> CALENDAR_EVENT_UPDATED;
      case CALENDAR_EVENT_CANCELED -> CALENDAR_EVENT_CANCELED;
      case WIKI_SHARED -> WIKI_SHARED;
      case WIKI_SHARE_ACCESS_REQUESTED -> WIKI_ACCESS_REQUESTED;
      case WIKI_SHARE_ACCESS_APPROVED -> WIKI_ACCESS_APPROVED;
      case BOARD_POST_CREATED -> BOARD_NEW_POST;
      case BOARD_POST_REMINDED -> BOARD_MUST_READ_REMINDER;
      case BOARD_POST_DRAFT_REVIEW -> BOARD_DRAFT_REVIEW;
      case APPROVAL_TURN -> APPROVAL_TURN;
      case APPROVAL_REFERENCE -> APPROVAL_REFERENCE;
      // 완료·반려·보류는 기안자가 받는 「결재 결과」 한 줄로 모은다.
      case APPROVAL_APPROVED, APPROVAL_REJECTED, APPROVAL_HELD -> APPROVAL_RESULT;
      case APPROVAL_APPROVER_UNAVAILABLE -> APPROVAL_APPROVER_UNAVAILABLE;
      // 개인 비서 연결 회수(WP-1170)는 설정 줄이 없다 — 늘 보내므로 설정 판정을 거치지 않는다(NotificationService).
      // 새 앱 연결(WP-1686)도 모르는 연결을 알아채게 하는 계정 알림이라 같은 이유로 줄이 없다.
      // 메일 발송 실패(WP-1786)도 내 메일이 안 나간 것을 알리는 계정 알림이라 줄이 없다.
      // 개인 비서 Gen:iA 로그인 만료 7일 전·만료(WP-2175)도 내 비서 로그인을 알리는 계정 알림이라 줄이 없다.
      // 회신 대기 지연(WP-2394)도 내가 담은 일의 놓침을 한 번 알리는 계정 알림이라 줄이 없다.
      case PERSONAL_ASSISTANT_REVOKED,
          OAUTH_APP_CONNECTED,
          MAIL_SEND_FAILED,
          MAIL_TODO_DELAYED,
          PERSONAL_ASSISTANT_LOGIN_EXPIRING,
          PERSONAL_ASSISTANT_LOGIN_EXPIRED ->
          throw new IllegalArgumentException(type + " 는 알림 설정 없이 늘 보낸다");
      // AI 실행 환경 노드 디스크 압박(WP-2361) — 관리자 전용 줄 하나.
      case AGENT_NODE_DISK -> AGENT_NODE_DISK;
      // AI 사용 한도 대기(WP-2108)는 줄이 범위마다 달라 종류만으로는 한 줄을 못 고른다 — forLimitScope 로 고른다(WP-2236).
      case AI_ASSISTANT_LIMIT_WAIT ->
          throw new IllegalArgumentException(type + " 는 범위로 줄을 고른다 — forLimitScope(scope) 를 쓴다");
    };
  }

  /**
   * AI 사용 한도 대기 알림의 범위(scope) → 설정 줄(WP-2236). 개인 비서만 「내 AI 비서」 줄이고, 워크스페이스 공통 비서·AI 계정·그 밖(null
   * 포함)은 관리용 줄로 모은다 — 모르는 범위도 관리용으로 보내 알림이 설정 없이 새지 않게 한다.
   */
  public static NotificationSettingItem forLimitScope(String scope) {
    return "PERSONAL_ASSISTANT".equals(scope) ? AI_LIMIT_PERSONAL : AI_LIMIT_MANAGED;
  }
}
