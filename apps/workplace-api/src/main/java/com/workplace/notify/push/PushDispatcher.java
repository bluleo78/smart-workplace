package com.workplace.notify.push;

import com.workplace.global.util.ChannelNames;
import com.workplace.global.util.Texts;
import java.util.LinkedHashSet;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 도메인 이벤트 → 푸시 발송. AFTER_COMMIT 에서만 동작(롤백 시 미발송)하고 pushExecutor 에서 실행해 인박스 SSE·도메인 응답과 분리한다. 모든 예외는
 * 로그만 남긴다(푸시는 best-effort). 인박스(이슈·캘린더)는 이벤트로, 메시지(DM·멘션)는 messaging 의 커밋 후 리스너가 {@link
 * #dispatchMessage} 를 직접 호출하는 방식으로 받는다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class PushDispatcher {

  /** 메시지 푸시 TTL(초) — 하루. 인박스보다 짧게 잡아 오래된 대화 알림이 뒤늦게 뜨지 않도록 한다. */
  static final int MESSAGE_TTL = 86400;

  private final PushContentService content;
  private final PushSender sender;

  /** 인박스 알림(이슈·캘린더) → 푸시. */
  @Async("pushExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onInboxPush(InboxPushRequestedEvent e) {
    try {
      PushMessage m = content.forInbox(e);
      if (m != null) sender.send(e.recipientIds(), m);
    } catch (Exception ex) {
      log.warn("[push] 인박스 푸시 실패 type={}: {}", e.type(), ex.getMessage());
    }
  }

  /**
   * 메시지(DM·멘션) → 푸시. 한 사람이 DM 과 멘션에 모두 해당하면 DM 으로 1회만.
   *
   * <p>이벤트 리스너가 아니라 직접 호출용이다 — 호출자(messaging MessagePushDispatcher)가 이미 커밋 후 pushExecutor 스레드에서 대상을
   * 계산한 뒤 부르므로, 여기서 다시 트랜잭션 이벤트로 발행하면(트랜잭션 밖이라) 리스너가 실행되지 않는다. 예외 로깅은 호출자가 한다.
   */
  public void dispatchMessage(MessagePushRequest e) {
    LinkedHashSet<Long> dm = new LinkedHashSet<>(e.dmRecipientIds());
    List<Long> mention =
        e.mentionedUserIds().stream().filter(id -> !dm.contains(id)).distinct().toList();
    boolean isDm = "DM".equals(e.channelKind());
    // channelName 이 null 이면(레이스로 채널이 지워졌거나 조회 실패) "#null · 작성자" 로 새지 않도록 대체 문구.
    String channelName = e.channelName() != null ? e.channelName() : "채널";
    String title =
        isDm ? e.authorName() : ChannelNames.hashName(channelName) + " · " + e.authorName();
    // 스레드 답글이면 ?thread 로 그 스레드 칸을 연다 — DM 화면도 스레드를 연다(WP-1083).
    String thread = e.parentMessageId() != null ? "?thread=" + e.parentMessageId() : "";
    String url = (isDm ? "/chat/dms/" : "/chat/channels/") + e.channelId() + thread;
    if (!dm.isEmpty()) sender.send(List.copyOf(dm), message(e, PushCategory.DM, title, url));
    if (!mention.isEmpty()) sender.send(mention, message(e, PushCategory.MENTION, title, url));
  }

  /**
   * 메일 새 알림 → 푸시(WP-1739). 이벤트 리스너가 아니라 직접 호출용이다 — MAIL 은 NotificationType 이 없어 알림함 행으로 만들지 않으므로(설계
   * 접근 1), 동기화 트랜잭션 커밋 뒤 호출자가 여기를 그대로 부른다(MailSyncService.sendNewMailQuietly — 동기화 스레드에서 실행,
   * pushExecutor 아님). 모든 예외는 로그만 남긴다 — 푸시는 best-effort 라서 발송 실패가 호출자까지 전파되면 안 된다.
   */
  public void dispatchMail(List<Long> userIds, PushMessage message) {
    try {
      sender.send(userIds, message);
    } catch (Exception ex) {
      log.warn("[push] 메일 푸시 실패: {}", ex.getMessage());
    }
  }

  /** DM/MENTION 공통 PushMessage 조립 — 카테고리·제목·url 만 다르고 tag(대화 단위 교체)·urgency·TTL 은 동일. */
  private static PushMessage message(
      MessagePushRequest e, PushCategory c, String title, String url) {
    return new PushMessage(
        e.tenantId(),
        c,
        Texts.truncateCodePoints(title, 120),
        e.preview(),
        url,
        "ch-" + e.channelId(),
        "high",
        MESSAGE_TTL);
  }
}
