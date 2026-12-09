package com.workplace.notify.push;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** 메시지 푸시 매핑 — DM/멘션 카테고리 분리, 중복 시 DM 우선, 제목·url·tag 규칙. */
class PushDispatcherMessageTest {

  final PushSender sender = mock(PushSender.class);
  final PushDispatcher dispatcher = new PushDispatcher(mock(PushContentService.class), sender);

  @Test
  void dm_sendsDmCategory_withAuthorTitle() {
    // 8L 이 DM 대상이자 멘션 대상 — DM 우선 dedup 검증: MENTION 카테고리로는 절대 다시 보내지 않는다.
    dispatcher.dispatchMessage(
        new MessagePushRequest(
            1L, 42L, "DM", null, 1234L, null, 7L, "박민수", "안녕", List.of(8L), List.of(8L)));

    ArgumentCaptor<PushMessage> m = ArgumentCaptor.forClass(PushMessage.class);
    verify(sender).send(eq(List.of(8L)), m.capture());
    assertThat(m.getValue().category()).isEqualTo(PushCategory.DM);
    assertThat(m.getValue().title()).isEqualTo("박민수");
    assertThat(m.getValue().url()).isEqualTo("/chat/dms/42");
    assertThat(m.getValue().tag()).isEqualTo("ch-42");
    assertThat(m.getValue().urgency()).isEqualTo("high");
    assertThat(m.getValue().ttlSeconds()).isEqualTo(86400);
    // send() 는 DM 1회만 — MENTION 중복 발송이 없었음을 상호작용 전체로 확정.
    verifyNoMoreInteractions(sender);
  }

  @Test
  void dm_threadReply_urlHasThread() {
    // DM 스레드 답글 — DM 화면에서 그 스레드 칸이 열리도록 ?thread 를 붙인다(WP-1083).
    dispatcher.dispatchMessage(
        new MessagePushRequest(
            1L, 42L, "DM", null, 1235L, 1234L, 7L, "박민수", "답글", List.of(8L), List.of()));

    ArgumentCaptor<PushMessage> m = ArgumentCaptor.forClass(PushMessage.class);
    verify(sender).send(eq(List.of(8L)), m.capture());
    assertThat(m.getValue().url()).isEqualTo("/chat/dms/42?thread=1234");
  }

  @Test
  void channel_nullChannelName_fallsBackTitle() {
    // 채널명 조회 실패/레이스로 channelName 이 null 이어도 "#null · 작성자" 로 새지 않아야 한다.
    dispatcher.dispatchMessage(
        new MessagePushRequest(
            1L, 5L, "CHANNEL", null, 10L, null, 7L, "박민수", "리뷰", List.of(), List.of(9L)));

    ArgumentCaptor<PushMessage> m = ArgumentCaptor.forClass(PushMessage.class);
    verify(sender).send(eq(List.of(9L)), m.capture());
    assertThat(m.getValue().title()).isEqualTo("#채널 · 박민수");
  }

  @Test
  void channelMention_threadReply_urlHasThread() {
    dispatcher.dispatchMessage(
        new MessagePushRequest(
            1L, 5L, "CHANNEL", "backend", 10L, 3L, 7L, "박민수", "리뷰", List.of(), List.of(9L)));

    ArgumentCaptor<PushMessage> m = ArgumentCaptor.forClass(PushMessage.class);
    verify(sender).send(eq(List.of(9L)), m.capture());
    assertThat(m.getValue().category()).isEqualTo(PushCategory.MENTION);
    assertThat(m.getValue().title()).isEqualTo("#backend · 박민수");
    assertThat(m.getValue().url()).isEqualTo("/chat/channels/5?thread=3");
  }

  /** WP-2581: 채널 이름이 이미 # 으로 시작하면 제목에 # 을 덧붙이지 않는다. */
  @Test
  void channel_hashPrefixedName_titleHasSingleHash() {
    dispatcher.dispatchMessage(
        new MessagePushRequest(
            1L, 5L, "CHANNEL", "#공지", 10L, null, 7L, "박민수", "리뷰", List.of(), List.of(9L)));

    ArgumentCaptor<PushMessage> m = ArgumentCaptor.forClass(PushMessage.class);
    verify(sender).send(eq(List.of(9L)), m.capture());
    assertThat(m.getValue().title()).isEqualTo("#공지 · 박민수");
  }
}
