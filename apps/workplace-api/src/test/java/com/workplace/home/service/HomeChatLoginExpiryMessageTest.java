package com.workplace.home.service;

import static com.workplace.home.service.HomeChatPumpTestSupport.forUser;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.auth.service.PersonalAssistantService;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.outbound.AiAgentChatClient;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.LimitWaitFixtures;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataRetrievalFailureException;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * WP-2175: 홈 비서 실패 문구 갈림 — 「한도 → 개인 비서 Gen:iA 로그인 만료 → 기존 일반 문구」 순서를 고정한다. 실제 개시 흐름(startChat →
 * pump → composeStream 오류 콽백)을 홈 채팅 기존 테스트와 같이 쓰고, home.chat.error 에 실린 message 로 무엇으로 끝났는지 본다.
 *
 * <p>@Transactional 을 쓰지 않는다 — 펌프 스레드의 ASSISTANT 영속이 별도 tx 로 커밋되어야 하기 때문이다(HomeChatTerminalTest 와
 * 같음). 만든 사용자·자격은 @AfterEach 에서 회수한다.
 */
class HomeChatLoginExpiryMessageTest extends ExternalClientMockedTestBase {

  /** ai-agent 가 주는 일반 실패 문구 — AiAgentChatClient.GENERIC_ERROR 와 같은 값(프라이빗 상수라 테스트가 다시 적는다). */
  private static final String GENERIC_ERROR = "AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.";

  @Autowired HomeChatService chatService;
  @Autowired AssistantResolver assistantResolver;
  @Autowired SseRegistry sseRegistry;
  @Autowired AiAgentChatClient chatClient;
  @Autowired DSLContext dsl;
  @Autowired PersonalAssistantRepository personalRepo;
  @Autowired AiAgentCredentialRepository credentialRepo;
  @Autowired AssistantLimitWaitService waitService;
  @Autowired PlatformTransactionManager txManager;

  /**
   * 판정 메서드 스파이(WP-2175 리뷰) — 기본은 실제 위임이라 나머지 테스트는 실제 판정을 그대로 탄다. 실패 방어 테스트에서만 이 메서드가 예외를 던지게
   * 스텁한다(테스트 메서드마다 자동 초기화).
   */
  @MockitoSpyBean PersonalAssistantService personalAssistant;

  /** 펌프를 호출 스레드에서 돌리는 핸들(WP-1918) — startChat 이 돌아올 때 펌프가 끝나 있어 래치 대기가 없다. */
  private AutoCloseable inlinePump;

  private final List<Long> owners = new ArrayList<>();
  private final List<Long> agents = new ArrayList<>();
  private final List<Long> credentials = new ArrayList<>();

  @BeforeEach
  void openInlinePump() {
    inlinePump = HomeChatPumpTestSupport.inline(chatService);
  }

  @AfterEach
  void cleanup() throws Exception {
    inlinePump.close();
    // 자격 → 사람 순으로 지운다(외래키). personal_assistant FK 를 먼저 끊어 사람·비서를 한꺼번에 회수한다.
    if (!credentials.isEmpty()) {
      dsl.deleteFrom(com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL)
          .where(com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL.ID.in(credentials))
          .execute();
      credentials.clear();
    }
    if (!owners.isEmpty()) {
      dsl.update(com.workplace.jooq.Tables.USER)
          .set(com.workplace.jooq.Tables.USER.PERSONAL_ASSISTANT_AGENT_ID, (Long) null)
          .where(com.workplace.jooq.Tables.USER.ID.in(owners))
          .execute();
    }
    List<Long> all = new ArrayList<>(owners);
    all.addAll(agents);
    owners.clear();
    agents.clear();
    if (!all.isEmpty()) {
      dsl.deleteFrom(com.workplace.jooq.Tables.USER)
          .where(com.workplace.jooq.Tables.USER.ID.in(all))
          .execute();
    }
  }

  /** seedCaller 가 만든 개인 비서 AGENT · 자격 — 해석기 스텁이 그 자격으로 돈 턴을 흉내내게 한다(WP-2175 리뷰). */
  private long seededAgentId;

  private long seededCredentialId;

  private void stubAssistant() {
    when(assistantResolver.resolve(anyLong()))
        .thenReturn(
            new AssistantSpec(
                seededAgentId, "claude-sonnet-4-6", "NORMAL", 8, null, seededCredentialId));
  }

  /**
   * 사람(호출자)과 그 사람의 개인 비서 AGENT · 자격 1건을 만든다 — login_source·login_expires_at 을 시험 조건대로 넣어 「Gen:iA 만료
   * 여부」를 조작한다(WP-2175). 실제 등록물과 같은 모양이다 — Gen:iA 는 top-level provider 가 {@code opencode} 이고 메타만
   * {@code login_source='genia'} 다. 만료 판정은 호출자 자신의 개인 비서 자격을 읽고, 실패한 턴이 그 자격으로 돈 것은 stubAssistant 가
   * 같은 자격 id 를 싣는 것으로 재현한다(WP-2175 리뷰 — 다른 비서의 실패는 「로그인 만료」로 가리지 않는다).
   */
  private long seedCaller(String provider, String loginSource, Instant loginExpiresAt) {
    long owner = TestFixtures.createHuman(dsl);
    long agent = TestFixtures.createPersonalAssistant(dsl, owner);
    personalRepo.setAgentId(owner, agent);
    long credentialId =
        credentialRepo.insert(
            agent,
            provider,
            "iv:ct",
            "Gen:iA",
            owner,
            null,
            loginSource,
            loginSource == null ? null : "user@genia.example",
            loginExpiresAt == null
                ? null
                : OffsetDateTime.ofInstant(loginExpiresAt, ZoneOffset.UTC));
    owners.add(owner);
    agents.add(agent);
    credentials.add(credentialId);
    seededAgentId = agent;
    seededCredentialId = credentialId;
    return owner;
  }

  /** composeStream 이 그 사용자의 호출에만 지금 오류를 돌려주게 스텁한다 — 다른 사용자의 늦은 펌프가 섞이지 않는다. */
  private void stubError(long uid, AiAgentChatClient.ChatError err) throws Exception {
    doAnswer(
            inv -> {
              Consumer<AiAgentChatClient.ChatError> onError = inv.getArgument(3);
              onError.accept(err);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());
  }

  /** home.chat.error 에 실린 사용자 문구 — 갈림의 결과가 그대로 보이는 자리. */
  private String errorMessage(long uid) {
    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> captor = ArgumentCaptor.forClass(Map.class);
    verify(sseRegistry).fanOut(eq(Set.of(uid)), eq("home.chat.error"), captor.capture());
    return (String) captor.getValue().get("message");
  }

  /**
   * 검토 초점 5 — 만료된 Gen:iA 자격이라도 사용 한도 실패는 한도 문구로 끝난다: 한도는 언제 풀리는지가 더 급해 만료 안내로 바뀌면 사용자가 재시도 시점을 잃는다.
   */
  @Test
  void limitFailure_keepsLimitMessageWhenGeniaExpired() throws Exception {
    LimitWaitFixtures fixtures = new LimitWaitFixtures(txManager, dsl, credentialRepo);
    try {
      var f = fixtures.create();
      long uid = seedCaller("opencode", "genia", Instant.now().minus(Duration.ofDays(1)));
      doReturn(f.spec()).when(assistantResolver).resolve(anyLong());
      Instant resets = Instant.now().plus(Duration.ofHours(2));
      stubError(
          uid, new AiAgentChatClient.ChatError(GENERIC_ERROR, "PROVIDER_LIMIT", resets.toString()));

      TenantContext.set(1L);
      chatService.startChat(uid, null, "안녕");

      String message = errorMessage(uid);
      Instant until = waitService.activeUntil(f.credentialId()).orElseThrow();
      assertThat(message).isEqualTo(AssistantLimitWaitService.waitingMessage(until, Instant.now()));
      assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
    } finally {
      TenantContext.clear();
      fixtures.cleanup();
    }
  }

  /** WP-2948: 로그인 만료 안내 문구는 합니다체다 — 웹이 같은 글자를 사용자용 실패 사유로 받으므로 값을 고정한다. */
  @Test
  void 로그인_만료_문구는_웹이_받는_합니다체_글자다() {
    assertThat(HomeChatService.LOGIN_EXPIRED_MESSAGE)
        .isEqualTo("Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.");
  }

  /** 본 목적 — 만료된 Gen:iA 자격의 비서 호출 실패는 일반 실패 대신 「로그인 만료」 문구로 안내한다(WP-2175). */
  @Test
  void 만료된_genia_자격증명이면_로그인_만료_문구를_쓴다() throws Exception {
    long uid = seedCaller("opencode", "genia", Instant.now().minus(Duration.ofDays(1)));
    stubAssistant();
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));

    chatService.startChat(uid, null, "안녕");

    assertThat(errorMessage(uid)).isEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
  }

  /**
   * 검토 초점 2(WP-2175 리뷰) — 사용자 본인의 Gen:iA 자격은 만료돼 있어도, 실패한 턴이 <b>다른 비서의 자격</b>으로 돈 것이라면 「로그인 만료」로
   * 안내하지 않는다: 그 턴의 실패 원인은 본인 자격의 만료가 아니므로 잘못된 지시가 된다(공용 비서 등으로 호출한 경우).
   */
  @Test
  void 다른_비서의_자격으로_실패하면_로그인_만료로_안내하지_않는다() throws Exception {
    long uid = seedCaller("opencode", "genia", Instant.now().minus(Duration.ofDays(1)));
    // 실패한 턴이 만료 자격과 다른 비서의 자격으로 돈다고 재현한다 — 턴이 쓴 자격 id 를 어긋나게 싣는다.
    doReturn(
            new AssistantSpec(
                seededAgentId, "claude-sonnet-4-6", "NORMAL", 8, null, seededCredentialId + 1))
        .when(assistantResolver)
        .resolve(anyLong());
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));

    chatService.startChat(uid, null, "안녕");

    String message = errorMessage(uid);
    assertThat(message).isEqualTo(GENERIC_ERROR);
    assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
  }

  /**
   * 검토 후속(WP-2175 리뷰) — 턴이 자격을 모르는 호출(공용 비서 폴백 등)은 만료 판정을 아예 하지 않고 기존 일반 문구로 끝낸다: 자격이 없으니 만료와 무관하고,
   * 판정 쿼리도 굳이 쓸 필요가 없다.
   */
  @Test
  void 턴에_자격이_없으면_로그인_만료_판정을_보지_않고_일반_문구로_끝낸다() throws Exception {
    long uid = seedCaller("opencode", "genia", Instant.now().minus(Duration.ofDays(1)));
    // 자격 id 없는 5인자 생성 — 공용 비서 폴백처럼 자격 없이 도는 턴을 흉내낸다.
    doReturn(new AssistantSpec(seededAgentId, "claude-sonnet-4-6", "NORMAL", 8, null))
        .when(assistantResolver)
        .resolve(anyLong());
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));

    chatService.startChat(uid, null, "안녕");

    String message = errorMessage(uid);
    assertThat(message).isEqualTo(GENERIC_ERROR);
    assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
    // 만료 판정을 쓰지 않았다 — 자격이 없는 턴이라 조회할 필요가 없기 때문이다.
    verify(personalAssistant, never()).geniaLoginExpiry(anyLong(), any(Instant.class));
  }

  /**
   * 검토 초점 4 — 만료가 되지 않은 Gen:iA 자격의 인증 실패는 「로그인 만료」로 부르지 않는다: 로그인이 아직 살아있는데 다시 로그인하라고 하면 잘못된 지시다.
   */
  @Test
  void authFailureWithoutExpiredGeniaLogin_keepsGenericMessage() throws Exception {
    long uid = seedCaller("opencode", "genia", Instant.now().plus(Duration.ofDays(1)));
    stubAssistant();
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));

    chatService.startChat(uid, null, "안녕");

    String message = errorMessage(uid);
    assertThat(message).isEqualTo(GENERIC_ERROR);
    assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
  }

  /**
   * 검토 초점 4 — Gen:iA 로그인으로 얻지 않은 연결(OpenAI 호환 키 오류 등)의 인증 실패는 기존 일반 문구를 유지한다 — login_source 가 genia
   * 가 아니면 만료와 무관하게 「로그인 만료」로 바꾸지 않는다.
   */
  @Test
  void genia가_아니면_기존_일반_문구를_쓴다() throws Exception {
    long uid = seedCaller("opencode", null, null);
    stubAssistant();
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));

    chatService.startChat(uid, null, "안녕");

    String message = errorMessage(uid);
    assertThat(message).isEqualTo(GENERIC_ERROR);
    assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
  }

  /**
   * 실패 경로 보강(WP-2175 리뷰) — 자격 조회가 예외를 던져도(비정상 데이터·DB 오류 등) 판정이 터지지 않고 기존 일반 문구로 떨어진다: 이 판정은 비한도 실패
   * 처리 경로에서 불리므로 내부 예외 메시지가 사용자 문구로 노출되면 안 된다(한도 markLimit 와 같은 규칙).
   *
   * <p>실제 빈을 교체하지 않고 스파이로 유도한다 — 스파이는 기본이 실제 위임이라 나머지 테스트의 실제 판정 동작을 그대로 두고, 이 테스트에서만 판정 메서드가 예외를
   * 던지게 스텁한다.
   */
  @Test
  void 자격_조회가_실패해도_기존_일반_문구로_떨어진다() throws Exception {
    long uid = seedCaller("opencode", "genia", Instant.now().minus(Duration.ofDays(1)));
    stubAssistant();
    stubError(uid, AiAgentChatClient.ChatError.plain(GENERIC_ERROR));
    // 자격 조회 실패를 유도 — 판정 메서드가 예외를 던지게 스텁(DB 오류를 흉내낸다).
    doThrow(new DataRetrievalFailureException("자격 조회 실패(시험이 유도한 예외)"))
        .when(personalAssistant)
        .geniaLoginExpiry(anyLong(), any(Instant.class));

    chatService.startChat(uid, null, "안녕");

    String message = errorMessage(uid);
    assertThat(message).isEqualTo(GENERIC_ERROR);
    assertThat(message).isNotEqualTo(HomeChatService.LOGIN_EXPIRED_MESSAGE);
  }
}
