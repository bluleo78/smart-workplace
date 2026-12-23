package com.workplace.notify.push;

import com.workplace.notify.dto.NotificationType;
import java.util.List;

/**
 * 인박스 알림이 생성됐음을 알리는 notify 내부 이벤트. NotificationService 가 insert 직후 발행하고, 커밋 후 PushDispatcher 가 푸시로
 * 내보낸다. recipientIds 는 실제 insert 된 수신자(actor 제외·중복 제거 후).
 * issueId/eventId/wikiPageId/boardPostId/boardPostDraftId/approvalDocumentId 중 유형에 맞는 하나만 채워진다.
 *
 * <p>category 는 이 수신자 묶음의 푸시 페이로드 분류(서비스워커 표시·억제·미리보기 가림 단위 — 받을지 여부는 알림 설정이 insert 전에 이미 걸렀다,
 * WP-913). 대개 {@link PushCategory#of} 그대로지만, 같은 알림 유형이라도 수신자마다 분류가 다를 수 있어(AI_QUESTION — 멘션된 사람은
 * MENTION, 나머지는 ISSUE, WP-452) 이벤트에 명시한다.
 *
 * <p>statusName 은 STATUS_CHANGED 알림의 새 상태 이름(WP-869, 그 외·이름 없으면 null). agentWorkState 는 AI 작업 상태로
 * 생긴 알림의 원인 상태(WP-913 — REVIEW·FAILED·REJECTED·INPUT_REQUIRED·AUTH_REQUIRED·BLOCKED, 그 외 null)로, 푸시
 * 문구를 인박스와 같은 상태별 문구로 만든다. 메일 발송 실패(MAIL_SEND_FAILED, WP-1786)는 eventTitle 에 메일 제목, mailDraftId 에 그
 * 임시보관 id, mailSendUnknown 에 변형(true = 보냈는지 확인하지 못함, false = 보내지 못함)을 싣는다.
 */
public record InboxPushRequestedEvent(
    long tenantId,
    NotificationType type,
    PushCategory category,
    List<Long> recipientIds,
    Long actorId,
    Long issueId,
    Long eventId,
    Long wikiPageId,
    String eventTitle,
    String statusName,
    String agentWorkState,
    Long mailDraftId,
    boolean mailSendUnknown,
    String actorLabel,
    Long boardPostId,
    Long boardPostDraftId,
    Long approvalDocumentId) {

  /** 글 초안 확인 부탁(WP-3169) — 확인할 사람 한 명, 가리키는 대상은 boardPostDraftId 하나다. */
  public static InboxPushRequestedEvent boardDraft(
      long tenantId, long reviewerId, long actorId, long draftId) {
    NotificationType type = NotificationType.BOARD_POST_DRAFT_REVIEW;
    return new InboxPushRequestedEvent(
        tenantId,
        type,
        PushCategory.of(type),
        List.of(reviewerId),
        actorId,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        null,
        null,
        draftId,
        null);
  }

  /** 결재 알림(WP-3196) — 가리키는 대상은 approvalDocumentId 하나다. actorId 는 처리 불가 알림이면 null. */
  public static InboxPushRequestedEvent approval(
      long tenantId,
      NotificationType type,
      List<Long> recipientIds,
      Long actorId,
      long approvalDocumentId) {
    return new InboxPushRequestedEvent(
        tenantId,
        type,
        PushCategory.of(type),
        recipientIds,
        actorId,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        null,
        null,
        null,
        approvalDocumentId);
  }

  /** 게시판 글 알림(새 글 WP-3158·필독 다시 알림 WP-3167) — 가리키는 대상은 boardPostId 하나다. */
  public static InboxPushRequestedEvent boardPost(
      long tenantId,
      NotificationType type,
      List<Long> recipientIds,
      long actorId,
      long boardPostId) {
    return new InboxPushRequestedEvent(
        tenantId,
        type,
        PushCategory.of(type),
        recipientIds,
        actorId,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        null,
        boardPostId,
        null,
        null);
  }

  /** boardPostId·boardPostDraftId·approvalDocumentId 없이 만드는 생성자 — 게시판 글·결재 알림이 아닌 알림용. */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId,
      Long wikiPageId,
      String eventTitle,
      String statusName,
      String agentWorkState,
      Long mailDraftId,
      boolean mailSendUnknown,
      String actorLabel) {
    this(
        tenantId,
        type,
        category,
        recipientIds,
        actorId,
        issueId,
        eventId,
        wikiPageId,
        eventTitle,
        statusName,
        agentWorkState,
        mailDraftId,
        mailSendUnknown,
        actorLabel,
        null,
        null,
        null);
  }

  /**
   * actorLabel 없이 만드는 생성자 — 연동 행위자(WP-2367)가 아닌 모든 알림용. actorLabel 은 행위자 사용자가 없는 연동 변경의 라벨(「GitLab
   * 연동」)로, 푸시 문구가 「시스템」 대신 쓴다.
   */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId,
      Long wikiPageId,
      String eventTitle,
      String statusName,
      String agentWorkState,
      Long mailDraftId,
      boolean mailSendUnknown) {
    this(
        tenantId,
        type,
        category,
        recipientIds,
        actorId,
        issueId,
        eventId,
        wikiPageId,
        eventTitle,
        statusName,
        agentWorkState,
        mailDraftId,
        mailSendUnknown,
        null);
  }

  /**
   * mailDraftId·mailSendUnknown 없이 만드는 생성자 — 메일 발송 실패 알림(MAIL_SEND_FAILED, WP-1786)이 아닌 모든 알림용. 그
   * 알림만 푸시 클릭 대상(그 임시보관 쓰기 창)과 문구 변형을 만들려고 임시보관 id 와 「확인하지 못함」 여부를 싣는다.
   */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId,
      Long wikiPageId,
      String eventTitle,
      String statusName,
      String agentWorkState) {
    this(
        tenantId,
        type,
        category,
        recipientIds,
        actorId,
        issueId,
        eventId,
        wikiPageId,
        eventTitle,
        statusName,
        agentWorkState,
        null,
        false,
        null);
  }

  /** agentWorkState 없이 만드는 생성자 — AI 작업 상태 알림(WP-913)이 아닌 모든 알림용. */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId,
      Long wikiPageId,
      String eventTitle,
      String statusName) {
    this(
        tenantId,
        type,
        category,
        recipientIds,
        actorId,
        issueId,
        eventId,
        wikiPageId,
        eventTitle,
        statusName,
        null);
  }

  /**
   * statusName 없이 만드는 생성자 — 상태 변경 알림이 아닌 모든 알림용. statusName 은 STATUS_CHANGED 의 새 상태 이름(WP-869)으로,
   * 푸시 문구를 「상태를 '검토 중'으로 변경했습니다」로 만든다(조사는 받침에 맞춘다).
   */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId,
      Long wikiPageId,
      String eventTitle) {
    this(
        tenantId,
        type,
        category,
        recipientIds,
        actorId,
        issueId,
        eventId,
        wikiPageId,
        eventTitle,
        null);
  }

  /**
   * 이슈·일정 알림용 — 노트 공유 알림이 아니면 wikiPageId 는 없고, 일정 제목은 싣지 않는다(가리킬 일정이 있으면 푸시가 일정 행에서 제목을 읽는다).
   * eventTitle 은 일정 행이 없는 취소 알림(WP-712)과 새 앱 연결 알림(OAUTH_APP_CONNECTED — 앱 이름, WP-1686)만 채운다.
   */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      PushCategory category,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId) {
    this(tenantId, type, category, recipientIds, actorId, issueId, eventId, null, null);
  }

  /** 카테고리를 유형 기본값({@link PushCategory#of})으로 정하는 생성자 — 수신자별 분기가 없는 대부분의 알림용. */
  public InboxPushRequestedEvent(
      long tenantId,
      NotificationType type,
      List<Long> recipientIds,
      Long actorId,
      Long issueId,
      Long eventId) {
    this(
        tenantId, type, PushCategory.of(type), recipientIds, actorId, issueId, eventId, null, null);
  }
}
