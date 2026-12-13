package com.workplace.messaging;

import static com.workplace.jooq.Tables.CHANNEL_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.messaging.dto.ChannelResponse;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.exception.ChannelNotMemberException;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageReadEvent;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.MessageService;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/** 읽음 추적(markRead watermark) + 채널 unread-count 집계 통합 테스트. */
@Transactional
@RecordApplicationEvents
class MessageReadTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired ChannelService channelService;
  @Autowired MessageService messageService;
  @Autowired ChannelRepository channelRepo;
  @Autowired ApplicationEvents events;

  private long author;
  private long reader;
  private long channelId;

  /** 테스트 격리를 위해 UUID suffix 유니크 유저 INSERT 후 ID 반환. */
  private long seedUser() {
    String suffix = UUID.randomUUID().toString().replaceAll("-", "").substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, "read_" + suffix)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "Read" + suffix)
        .set(USER.EMAIL, "read_" + suffix + "@example.com")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** channelId 채널에서 reader 의 unreadCount 조회(findMyChannels 사이드바 응답 기준). */
  private long readerUnread() {
    return channelRepo.findMyChannels(reader).stream()
        .filter(c -> c.id() == channelId)
        .map(ChannelResponse::unreadCount)
        .findFirst()
        .orElseThrow();
  }

  /** channel_member.last_read_message_id 직접 조회. */
  private Long lastRead(long userId) {
    return dsl.select(CHANNEL_MEMBER.LAST_READ_MESSAGE_ID)
        .from(CHANNEL_MEMBER)
        .where(CHANNEL_MEMBER.CHANNEL_ID.eq(channelId).and(CHANNEL_MEMBER.USER_ID.eq(userId)))
        .fetchOne(CHANNEL_MEMBER.LAST_READ_MESSAGE_ID);
  }

  @BeforeEach
  void setUp() {
    author = seedUser();
    reader = seedUser();
    channelId = channelRepo.insertPublic("read-채널", author);
    channelService.join(author, channelId);
    channelService.join(reader, channelId);
  }

  /** markRead(upto) 가 last_read 를 upto 로 갱신하고, 더 작은 upto 로는 감소하지 않는다(GREATEST). */
  @Test
  void markRead_setsWatermark_andDoesNotDecrease() {
    long m1 = messageService.create(author, channelId, new CreateMessageRequest("1")).id();
    long m2 = messageService.create(author, channelId, new CreateMessageRequest("2")).id();

    messageService.markRead(reader, channelId, m2);
    assertThat(lastRead(reader)).isEqualTo(m2);

    // 더 작은 watermark 로 다시 호출 → 감소하지 않음.
    messageService.markRead(reader, channelId, m1);
    assertThat(lastRead(reader)).isEqualTo(m2);
  }

  /** 타인이 작성한 N개의 미읽음 메시지 → unreadCount == N. 본인 작성 메시지는 제외. */
  @Test
  void unreadCount_countsOthersMessages_excludesOwn() {
    messageService.create(author, channelId, new CreateMessageRequest("a1"));
    messageService.create(author, channelId, new CreateMessageRequest("a2"));
    messageService.create(author, channelId, new CreateMessageRequest("a3"));
    // reader 본인이 작성한 메시지는 unread 에서 제외되어야 한다.
    messageService.create(reader, channelId, new CreateMessageRequest("self"));

    assertThat(readerUnread()).isEqualTo(3L);

    // 마지막까지 읽음 처리하면 0.
    long last = messageService.create(author, channelId, new CreateMessageRequest("a4")).id();
    messageService.markRead(reader, channelId, last);
    assertThat(readerUnread()).isEqualTo(0L);
  }

  /** 가입 시점에 last_read 가 최신 메시지로 초기화되어, 가입 이전 히스토리는 unread 로 보이지 않는다. */
  @Test
  void newMemberJoin_initializesLastRead_preJoinHistoryNotUnread() {
    long late = seedUser();
    // late 가입 전 author 가 메시지 3건 작성.
    messageService.create(author, channelId, new CreateMessageRequest("h1"));
    messageService.create(author, channelId, new CreateMessageRequest("h2"));
    messageService.create(author, channelId, new CreateMessageRequest("h3"));

    // 가입 경로(channelService.join → memberRepo.add)에서 last_read 를 최신 id 로 초기화.
    channelService.join(late, channelId);

    long lateUnread =
        channelRepo.findMyChannels(late).stream()
            .filter(c -> c.id() == channelId)
            .map(ChannelResponse::unreadCount)
            .findFirst()
            .orElseThrow();
    assertThat(lateUnread).isZero();

    // 가입 이후 새 메시지는 unread 로 집계된다.
    messageService.create(author, channelId, new CreateMessageRequest("after"));
    long after =
        channelRepo.findMyChannels(late).stream()
            .filter(c -> c.id() == channelId)
            .map(ChannelResponse::unreadCount)
            .findFirst()
            .orElseThrow();
    assertThat(after).isEqualTo(1L);
  }

  /** 비멤버가 markRead 시도 → ChannelNotMemberException(403). */
  @Test
  void markRead_nonMember_throwsNotMember() {
    long stranger = seedUser();
    long m1 = messageService.create(author, channelId, new CreateMessageRequest("x")).id();

    assertThatThrownBy(() -> messageService.markRead(stranger, channelId, m1))
        .isInstanceOf(ChannelNotMemberException.class);
  }

  /**
   * 본인 메시지만 새로 덮은 읽음은 watermark 는 올리되 읽음 이벤트를 내지 않는다(WP-2796) — 본인 메시지는 미읽음 배지·상대 읽음 표시에 나오지 않아,
   * 이벤트 반향은 프론트가 채널 목록을 두 번 다시 받는 것밖에 없다. watermark 는 올려야 캐치업「안 읽은」에 본인 글이 안 잡힌다.
   */
  @Test
  void markRead_ownMessageOnly_advancesWatermarkWithoutReadEvent() {
    long own = messageService.create(reader, channelId, new CreateMessageRequest("mine")).id();

    long eventsBefore = events.stream(MessageReadEvent.class).count();
    messageService.markRead(reader, channelId, own);

    assertThat(lastRead(reader)).isEqualTo(own);
    assertThat(events.stream(MessageReadEvent.class).count()).isEqualTo(eventsBefore);
  }

  /** 남이 쓴 메시지를 새로 덮은 읽음은 그대로 이벤트를 낸다 — 미읽음 배지 재계산·DM 상대 읽음 표시 갱신용(WP-2796). */
  @Test
  void markRead_othersMessageCovered_publishesReadEvent() {
    long m1 = messageService.create(author, channelId, new CreateMessageRequest("by-other")).id();

    long eventsBefore = events.stream(MessageReadEvent.class).count();
    messageService.markRead(reader, channelId, m1);

    assertThat(events.stream(MessageReadEvent.class).count()).isEqualTo(eventsBefore + 1);
  }

  /** 남이 쓴 메시지가 구간에 있어도 전부 삭제됐으면 이벤트를 내지 않는다 — 배지·읽음 표시에 안 나오기 때문(WP-2796). */
  @Test
  void markRead_onlyDeletedCovered_omitsReadEvent() {
    long m1 = messageService.create(author, channelId, new CreateMessageRequest("temp")).id();
    messageService.delete(author, m1); // soft delete — author 본인만 지울 수 있다

    long eventsBefore = events.stream(MessageReadEvent.class).count();
    messageService.markRead(reader, channelId, m1);

    assertThat(lastRead(reader)).isEqualTo(m1);
    assertThat(events.stream(MessageReadEvent.class).count()).isEqualTo(eventsBefore);
  }

  /**
   * 이미 읽은 위치가 있는 채널에서 본인 메시지만 더 덮어도 이벤트를 내지 않는다(WP-2796) — 구간의 아랫끝이 이전 위치(prev)여야 한다. 0 부터 세면 남이 쓴
   * 옛 메시지(m1) 가 구간에 남아 매번 이벤트가 난다.
   */
  @Test
  void markRead_ownMessageAfterPriorRead_omitsReadEvent() {
    long m1 = messageService.create(author, channelId, new CreateMessageRequest("other's")).id();
    messageService.markRead(reader, channelId, m1); // 이전 위치 = m1 (남이 쓴 메시지 — 이벤트 1회 발행)
    long own = messageService.create(reader, channelId, new CreateMessageRequest("mine")).id();

    long eventsBefore = events.stream(MessageReadEvent.class).count();
    messageService.markRead(reader, channelId, own);

    assertThat(lastRead(reader)).isEqualTo(own);
    assertThat(events.stream(MessageReadEvent.class).count()).isEqualTo(eventsBefore);
  }
}
