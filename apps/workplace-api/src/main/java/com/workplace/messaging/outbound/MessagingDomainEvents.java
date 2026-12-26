package com.workplace.messaging.outbound;

import com.workplace.global.dto.AiProgressStep;
import com.workplace.global.dto.MentionResponse;
import com.workplace.messaging.dto.LinkPreviewResponse;
import com.workplace.messaging.dto.MessageAttachmentResponse;
import com.workplace.messaging.dto.MessageResponse;
import java.time.Instant;
import java.util.List;

/** messaging 도메인 이벤트. AFTER_COMMIT 에서 디스패처가 수신해 채널 멤버에게 SSE fan-out. */
public final class MessagingDomainEvents {
  private MessagingDomainEvents() {}

  /** 메시지 작성 직후. SSE fan-out 용 — 완성된 MessageResponse 를 그대로 싣는다. */
  public record MessageCreatedEvent(long channelId, MessageResponse message) {}

  /**
   * 메시지 수정 직후. SSE fan-out 용. attachments 는 수정 뒤 첨부 전체 목록(WP-1679 — 수정에서 첨부를 뺄 수 있어 다른 사람 화면도 통째로
   * 바꾼다, 첨부가 없으면 빈 목록). 본문만 고친 수정도 늘 싣는다.
   */
  public record MessageUpdatedEvent(
      long channelId,
      long messageId,
      String body,
      List<MentionResponse> mentions,
      Instant editedAt,
      List<MessageAttachmentResponse> attachments) {}

  /**
   * 메시지 링크 미리보기가 바뀐 직후(WP-874) — 비동기 가져오기 저장·보낸 사람의 지우기. linkPreviews 는 바뀐 뒤 전체 목록(지우면 빈 목록). SSE
   * fan-out 용. dismissed 는 보낸 사람이 지운 경우(WP-896 — 웹이 앱 링크 카드도 감춘다).
   */
  public record LinkPreviewsChangedEvent(
      long channelId, long messageId, List<LinkPreviewResponse> linkPreviews, boolean dismissed) {}

  /** 메시지 soft-delete 직후. SSE fan-out 용. */
  public record MessageDeletedEvent(long channelId, long messageId) {}

  /** 읽음 표시 직후. SSE fan-out 용. */
  public record MessageReadEvent(
      long channelId, long userId, long lastReadMessageId, Instant readAt) {}

  /**
   * AI 「확인 필요」 판정이 채널 멤버에게 표시를 붙인 직후(WP-3658). SSE fan-out 용 — userIds 는 표시가 붙은 채널 멤버(받는 사람)이며
   * payload 에는 싣지 않는다.
   */
  public record AttentionChangedEvent(long channelId, List<Long> userIds) {}

  /** 스레드를 읽어 미읽음이 사라진 직후(WP-3658). SSE fan-out 용 — 읽은 본인의 다른 화면만 받는다. */
  public record ThreadReadEvent(long channelId, long rootId, long userId) {}

  /** 리액션 추가 직후. SSE fan-out 용. */
  public record ReactionAddedEvent(long channelId, long messageId, String emoji, long userId) {}

  /** 리액션 제거 직후. SSE fan-out 용. */
  public record ReactionRemovedEvent(long channelId, long messageId, String emoji, long userId) {}

  /** 채널 진행(progress) 알림 — AI 작업 단계 표시용 transient 이벤트(DB 저장 없음). */
  public record MessagingChannelProgressEvent(
      long channelId,
      long agentId,
      String agentName,
      String streamId,
      String phase,
      List<AiProgressStep> steps) {}

  /**
   * messaging 메시지가 AI 응답을 유발할 때만 발행. MessageService.create 가 트리거 조건을 판단해(채널 kind·멤버 정보 보유)
   * respondAsAgentId 를 확정하고 발행한다. AFTER_COMMIT async 디스패처는 단순 forward.
   *
   * @param tenantId 메시지가 작성된 워크스페이스 ID. AI 실행 범위를 같은 워크스페이스로 지정한다.
   * @param channelKind "CHANNEL" 또는 "DM"
   * @param respondAsAgentId 응답을 작성할 AGENT user id
   */
  public record MessageAiTriggerEvent(
      long tenantId,
      long channelId,
      String channelKind,
      long messageId,
      long respondAsAgentId,
      long actorId,
      String actorName,
      String actorKind,
      String body,
      List<MentionResponse> mentions,
      // 트리거 메시지의 parentMessageId(스레드 루트). null 이면 채널 인라인 멘션 — AI 답도 인라인.
      // 비-null 이면 AI 답이 그 스레드에 들어가도록 ai-agent 가 MCP 세션에 바인딩(mirror).
      Long triggerParentMessageId,
      Instant occurredAt) {}

  /** 채널 멤버십 변경 — 연동 드라이브 공간 멤버 reconcile 소스. members 는 변경 후 현재 전체 roster. */
  public record ChannelMembershipChangedEvent(
      long channelId, String channelName, List<Member> members, Instant occurredAt) {
    /** roster 1건 — role 은 채널 역할 OWNER/ADMIN/MEMBER. */
    public record Member(long userId, String role) {}
  }

  /** 채널 이름 변경 — 연동 드라이브 공간 이름 동기화 소스(WP-532). name 은 바뀐 뒤 이름. */
  public record ChannelRenamedEvent(long channelId, String name, Instant occurredAt) {}

  /**
   * 채널 하드 삭제 직전 — 연동 드라이브 공간을 함께 영구 삭제하는 소스(WP-525). 채널 행이 지워지면 drive_space.linked_channel_id 가 SET
   * NULL 로 끊겨 공간을 찾을 수 없으므로, 삭제 전에 같은 트랜잭션에서 동기 발행한다. actorId 는 삭제한 사람(변경 알림 발신자).
   */
  public record ChannelDeletingEvent(long channelId, long actorId, Instant occurredAt) {}

  /** 채널 보관 토글 — 연동 공간 읽기전용 반영 소스. */
  public record ChannelArchivedEvent(long channelId, boolean archived, Instant occurredAt) {}

  /**
   * 신규 메시지 작성 → 푸시 후보. MessageService.create 가 트랜잭션 안에서 이미 메모리에 있는 값만 담아 발행한다(추가 조회 없음). 수신 대상(채널
   * 종류·멤버 교집합) 계산은 커밋 후 MessagePushDispatcher 가 별도 트랜잭션에서 한다 — 조회 실패가 메시지 작성 트랜잭션을 abort 시키지 않도록.
   *
   * @param mentionedUserIds 본문 멘션 중 AGENT 가 아닌 사용자(작성자·비멤버 제외는 수신자 계산 단계에서)
   */
  public record MessagePushCandidateEvent(
      long tenantId,
      long channelId,
      long messageId,
      Long parentMessageId,
      long authorId,
      String authorName,
      String preview,
      List<Long> mentionedUserIds) {}
}
