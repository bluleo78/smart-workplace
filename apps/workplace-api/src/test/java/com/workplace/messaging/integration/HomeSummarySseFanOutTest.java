package com.workplace.messaging.integration;

import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.USER;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.outbound.AiAgentMessagingClient;
import com.workplace.messaging.outbound.dto.MessagingClassifyResult;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.repository.MessageRepository;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.MessageService;
import com.workplace.messaging.service.MessagingAttentionService;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.LongStream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 홈 「대화」 위젯이 읽는 요약의 두 변경(AI 확인 필요 판정·스레드 읽음) → 당사자에게만 SSE fan-out 통합 테스트(WP-3658).
 *
 * <p>커밋 뒤 전송을 보려면 트랜잭션 테스트가 아니어야 한다. 전송은 호출 스레드의 커밋 직후에 끝나므로 기다리지 않고 검증한다.
 */
class HomeSummarySseFanOutTest extends ExternalClientMockedTestBase {

  private static final String ATTENTION = "messaging.attention.changed";
  private static final String THREAD_READ = "messaging.thread.read";

  @Autowired SseRegistry registry;
  @Autowired AiAgentMessagingClient aiClient;
  @Autowired AssistantResolver assistantResolver;
  @Autowired DSLContext dsl;
  @Autowired ChannelService channelService;
  @Autowired MessageService messageService;
  @Autowired MessagingAttentionService attentionService;
  @Autowired ChannelRepository channelRepo;
  @Autowired ChannelMemberRepository memberRepo;
  @Autowired MessageRepository messageRepo;

  // 커밋되는 테스트라 만든 user id 를 추적해 채널(CASCADE)과 user 를 회수한다.
  private final List<Long> createdUserIds = new ArrayList<>();

  @AfterEach
  void cleanup() {
    if (createdUserIds.isEmpty()) return;
    dsl.deleteFrom(CHANNEL).where(CHANNEL.CREATED_BY.in(createdUserIds)).execute();
    dsl.deleteFrom(USER).where(USER.ID.in(createdUserIds)).execute();
    createdUserIds.clear();
  }

  /** 판정에서 표시가 붙은 사람 중 채널 멤버에게만 알린다 — 비멤버는 판정이 돌려줘도 받지 않는다. */
  @Test
  void attentionFlagged_notifiesOnlyFlaggedMembers() {
    long owner = seedUser("소유자");
    long named = seedUser("양동희");
    long other = seedUser("박서준");
    long outsider = seedUser("최바깥");
    long ch = seedChannel(owner, named, other);
    // 같은 사람을 두 번 돌려줘도 한 번만 보낸다.
    classifyReturns(named, named, outsider);
    // 이벤트를 내지 않게 저장소로 직접 넣어, 비동기 판정과 겹치지 않게 한다.
    messageRepo.insert(ch, owner, "동희가 배포했나?", List.of(), null);

    attentionService.onChannelMessageSync(ch);

    verify(registry)
        .fanOut(
            argThat((Collection<Long> ids) -> isOnly(ids, named)),
            eq(ATTENTION),
            eq(Map.of("channelId", ch)));
  }

  /** 관련 있는 사람이 없는 판정은 알리지 않는다. */
  @Test
  void attentionNoRelevant_sendsNothing() {
    long owner = seedUser("소유자");
    long named = seedUser("양동희");
    long ch = seedChannel(owner, named);
    classifyReturns();
    messageRepo.insert(ch, owner, "동희가 배포했나?", List.of(), null);

    attentionService.onChannelMessageSync(ch);

    verify(registry, never()).fanOut(anyCollection(), eq(ATTENTION), eq(Map.of("channelId", ch)));
  }

  /** 스레드를 읽으면 읽은 본인에게만 알린다. */
  @Test
  void threadRead_notifiesOnlyReader() {
    long reader = seedUser("읽는이");
    long author = seedUser("답글러");
    long ch = seedChannel(reader, author);
    long root = messageService.create(reader, ch, new CreateMessageRequest("부모")).id();
    messageService.create(author, ch, new CreateMessageRequest("답글", root));

    messageService.markThreadRead(reader, root);

    verify(registry)
        .fanOut(
            argThat((Collection<Long> ids) -> isOnly(ids, reader)),
            eq(THREAD_READ),
            eq(Map.of("channelId", ch, "rootId", root)));
  }

  /** 지울 미읽음이 없으면(다시 열기, 본인 답글뿐) 알리지 않는다. */
  @Test
  void threadReadAgain_sendsNothing() {
    long reader = seedUser("읽는이");
    long author = seedUser("답글러");
    long ch = seedChannel(reader, author);
    long root = messageService.create(reader, ch, new CreateMessageRequest("부모")).id();
    messageService.create(author, ch, new CreateMessageRequest("답글", root));
    long ownRoot = messageService.create(reader, ch, new CreateMessageRequest("혼잣말")).id();
    messageService.create(reader, ch, new CreateMessageRequest("내 답글", ownRoot));
    messageService.markThreadRead(reader, root);
    clearInvocations(registry);

    messageService.markThreadRead(reader, root);
    messageService.markThreadRead(reader, ownRoot);

    verify(registry, never())
        .fanOut(
            argThat((Collection<Long> ids) -> ids != null && ids.contains(reader)),
            eq(THREAD_READ),
            any());
  }

  /** 받는 사람이 정확히 그 한 명인가. */
  private static boolean isOnly(Collection<Long> ids, long userId) {
    return ids != null && ids.size() == 1 && ids.contains(userId);
  }

  /** 공용 비서를 준비하고, 판정이 주어진 사용자들을 관련 있다고 돌려주게 한다. */
  private void classifyReturns(long... userIds) {
    when(assistantResolver.resolveWorkspaceOrEmpty())
        .thenReturn(Optional.of(new AssistantSpec(777L, "test-model", "NORMAL", 8)));
    when(aiClient.classify(any()))
        .thenReturn(
            new MessagingClassifyResult(
                LongStream.of(userIds)
                    .mapToObj(id -> new MessagingClassifyResult.Relevant(id, "배포 여부 질문"))
                    .toList()));
  }

  /** 공개 채널을 만들고 소유자와 멤버를 가입시킨다. */
  private long seedChannel(long owner, long... members) {
    long ch = channelRepo.insertPublic("home-sse-" + suffix(), owner);
    channelService.join(owner, ch);
    for (long member : members) {
      memberRepo.add(ch, member, "MEMBER");
    }
    return ch;
  }

  /** 이름을 그대로 쓰는 유저를 넣는다(이름 프리필터 기준). */
  private long seedUser(String name) {
    String suffix = suffix();
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "homesse_" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, name)
            .set(USER.EMAIL, "homesse_" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    createdUserIds.add(id);
    return id;
  }

  private static String suffix() {
    return UUID.randomUUID().toString().replaceAll("-", "").substring(0, 8);
  }
}
