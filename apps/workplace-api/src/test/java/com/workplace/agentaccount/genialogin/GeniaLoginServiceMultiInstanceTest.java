package com.workplace.agentaccount.genialogin;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.GENIA_LOGIN_SESSION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.agentaccount.dto.GeniaLoginResponse;
import com.workplace.agentaccount.dto.GeniaLoginStartRequest;
import com.workplace.agentaccount.exception.GeniaLoginNotFoundException;
import com.workplace.agentaccount.genialogin.GeniaLoginClient.LoginStart;
import com.workplace.agentaccount.genialogin.GeniaLoginClient.PollResult;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Gen:iA 로그인 진행이 DB 에 있어 다른 인스턴스(파드)에서도 이어지는지(WP-1976) — 한 파드에서 시작하고 다른 파드에서 조회·취소·폴링한다. 커밋되는 트랜잭션이
 * 필요해 {@code @Transactional} 을 쓰지 않는다. 두 번째 인스턴스는 같은 의존성으로 직접 만들고 시계를 옮겨 폴링 간격·임대 만료를 재현한다. Gen:iA
 * 서버는 MockitoBean 스텁이며 토큰 값은 모두 가짜다.
 */
class GeniaLoginServiceMultiInstanceTest extends IntegrationTestBase {

  private static final String STATE = "st-SECRET-multi-instance";
  private static final String AUTHORIZE_URL = "https://login.example.test/authorize?client=x";
  // 토큰 만료는 테스트가 도는 때보다 늘 먼 미래여야 한다 — 고정 날짜가 지나면 「진행 만료 < 토큰 만료」 단언이 깨진다.
  private static final Instant TOKEN_EXPIRES = Instant.parse("2099-12-31T00:00:00Z");

  @Autowired GeniaLoginClient client;
  @Autowired AgentAccountService accountService;
  @Autowired GeniaLoginSessionRepository repo;
  @Autowired EncryptionService encryption;
  @Autowired PlatformTransactionManager txManager;
  @Autowired GeniaLoginProperties props;

  private final List<Long> tenants = new ArrayList<>();
  private long user;
  private long user2;
  private Instant t0;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    user = TestFixtures.activeMemberOfCurrentTenant(baseDsl, TestFixtures.createHuman(baseDsl));
    user2 = TestFixtures.activeMemberOfCurrentTenant(baseDsl, TestFixtures.createHuman(baseDsl));
    tenants.add(1L);
    t0 = Instant.now();
  }

  @AfterEach
  void cleanup() {
    for (Long t : tenants) {
      cleanupInTenant(
          t,
          () -> {
            baseDsl.deleteFrom(GENIA_LOGIN_SESSION).execute();
            baseDsl
                .deleteFrom(AGENT_ACCOUNT)
                .where(AGENT_ACCOUNT.CREATED_BY.in(user, user2))
                .execute();
          });
    }
    TenantContext.clear();
  }

  /** 지정 시각으로 고정한 서비스 인스턴스 — 같은 의존성을 공유하는 다른 파드를 흉내 낸다. */
  private GeniaLoginService instance(Instant at) {
    return new GeniaLoginService(
        client,
        accountService,
        repo,
        encryption,
        txManager,
        Clock.fixed(at, ZoneOffset.UTC),
        GeniaLoginService.MIN_POLL_LEASE,
        props);
  }

  private GeniaLoginService instanceA() {
    return instance(t0);
  }

  /** 폴링 간격(1초)이 지난 뒤의 인스턴스. */
  private GeniaLoginService instanceB() {
    return instance(t0.plusSeconds(5));
  }

  /** Gen:iA 시작 스텁 — 간격 1초, 10분 뒤 만료(시계를 옮겨도 만료되지 않게 t0 기준이 아니라 넉넉히). */
  private void stubStart() throws Exception {
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, Instant.now().plusSeconds(600)))
        .when(client)
        .start(anyString());
  }

  private static PollResult.Success success(String email) {
    return new PollResult.Success("tok-multi", TOKEN_EXPIRES, email, "member");
  }

  private long accountCount() {
    return baseDsl.fetchCount(AGENT_ACCOUNT, AGENT_ACCOUNT.CREATED_BY.eq(user));
  }

  @Test
  void startOnA_pollOnB_savesAccount() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    GeniaLoginService a = instanceA();
    String id = a.start(user, new GeniaLoginStartRequest("라벨", null)).id();

    GeniaLoginResponse viaB =
        instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(viaB.status()).isEqualTo("SUCCEEDED");
    assertThat(viaB.accountId()).isNotNull();
    assertThat(accountCount()).isEqualTo(1);

    // 같은 결과를 다른 파드에서도 멱등으로 받는다 — 폴링이 더 일어나지 않는다.
    GeniaLoginResponse viaA =
        instance(t0.plusSeconds(10)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(viaA.status()).isEqualTo("SUCCEEDED");
    assertThat(viaA.accountId()).isEqualTo(viaB.accountId());
    verify(client, times(1)).poll(anyString(), anyString());
    assertThat(accountCount()).isEqualTo(1);
  }

  @Test
  void cancelOnB_thenStatusOnA_404() throws Exception {
    stubStart();
    GeniaLoginService a = instanceA();
    String id = a.start(user, new GeniaLoginStartRequest(null, null)).id();

    instanceB().cancel(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);

    assertThatThrownBy(() -> a.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT))
        .isInstanceOf(GeniaLoginNotFoundException.class);
  }

  @Test
  void concurrentStatus_pollsOnce() throws Exception {
    stubStart();
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    doAnswer(
            inv -> {
              entered.countDown();
              release.await(10, TimeUnit.SECONDS);
              return new PollResult.Pending();
            })
        .when(client)
        .poll(anyString(), anyString());
    GeniaLoginService a = instance(t0.plusSeconds(5));
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    CompletableFuture<GeniaLoginResponse> first =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return a.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    // 첫 조회가 임대를 쥐고 폴링 중 — 다른 파드의 조회는 폴링하지 않고 지금 상태를 돌려준다.
    GeniaLoginResponse second =
        instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(second.status()).isEqualTo("PENDING");
    release.countDown();
    assertThat(first.get(10, TimeUnit.SECONDS).status()).isEqualTo("PENDING");

    verify(client, times(1)).poll(anyString(), anyString());
  }

  @Test
  void cancelDuringPoll_doesNotSaveAccount() throws Exception {
    stubStart();
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    doAnswer(
            inv -> {
              entered.countDown();
              release.await(10, TimeUnit.SECONDS);
              return success("a@iacloud.kr");
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginService b = instanceB();

    CompletableFuture<Object> polling =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return b.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } catch (GeniaLoginNotFoundException e) {
                return e;
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    // 폴링 응답을 기다리는 사이 다른 파드에서 취소가 끝난다.
    instanceA().cancel(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    release.countDown();
    polling.get(10, TimeUnit.SECONDS);

    assertThat(accountCount()).isZero();
  }

  /**
   * 폴링(임대 유효) 중에 만료 시각이 지나도 다른 파드의 조회가 진행을 EXPIRED 로 끝내지 않는다 — 끝내면 폴링이 성공해 계정이 저장되는데 사용자는 EXPIRED 를
   * 보는 불일치가 생긴다. 임대가 살아 있는 동안은 폴링이 먼저 끝나고, 최종 상태는 SUCCEEDED 와 저장된 계정이 일치해야 한다.
   */
  @Test
  void expiryDuringLivePoll_otherInstanceDoesNotExpire_consistentResult() throws Exception {
    // 만료 t0+20, 폴링은 t0+5 에 시작(임대 ~t0+35), 다른 파드는 t0+25 에 조회 — 만료는 지났지만 임대는 살아 있다.
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, t0.plusSeconds(20)))
        .when(client)
        .start(anyString());
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    doAnswer(
            inv -> {
              entered.countDown();
              release.await(10, TimeUnit.SECONDS);
              return success("a@iacloud.kr");
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginService poller = instanceB();

    CompletableFuture<GeniaLoginResponse> polling =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return poller.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    // 폴링 응답을 기다리는 사이 만료 시각이 지난 다른 파드가 조회한다 — 임대가 살아 있어 EXPIRED 로 끝내지 않는다.
    GeniaLoginResponse during =
        instance(t0.plusSeconds(25)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(during.status()).isEqualTo("PENDING");
    release.countDown();
    polling.get(10, TimeUnit.SECONDS);

    // 결과가 일관된다 — 계정이 저장됐으면 상태도 SUCCEEDED.
    GeniaLoginResponse last =
        instance(t0.plusSeconds(26)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(last.status()).isEqualTo("SUCCEEDED");
    assertThat(last.accountId()).isNotNull();
    assertThat(accountCount()).isEqualTo(1);
  }

  /**
   * 임대를 쥔 파드가 폴링 중에 죽으면(임대만 남음) 임대 안에서는 다른 파드도 폴링하지 않고, 임대가 지나면 이어받아 폴링한다. 죽은 파드는 임대를 직접 잡아 흉내
   * 낸다(폴링 예외는 이제 FAILED 로 끝내 임대를 풀기 때문이다).
   */
  @Test
  void leaseExpired_otherInstanceContinues() throws Exception {
    stubStart();
    doReturn(new PollResult.Pending()).when(client).poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    // 죽은 파드가 t0+5 에 잡은 임대(30초)가 남아 있다.
    Boolean leased =
        callInTenant(
            1L,
            () ->
                repo.tryAcquireLease(
                    id,
                    java.util.UUID.randomUUID(),
                    t0.plusSeconds(5),
                    t0.plusSeconds(5).plus(GeniaLoginService.MIN_POLL_LEASE)));
    assertThat(leased).isTrue();
    // 임대 안에서는 다른 파드도 폴링하지 않는다.
    assertThat(
            instance(t0.plusSeconds(20))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("PENDING");
    verify(client, times(0)).poll(anyString(), anyString());
    // 임대가 지나면 이어받아 폴링한다.
    assertThat(
            instance(t0.plusSeconds(36))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("PENDING");
    verify(client, times(1)).poll(anyString(), anyString());
  }

  /** 폴링 중 예상하지 못한 예외는 조회를 500 으로 끝내지 않고 FAILED 로 끝내며 비밀·임대를 푼다 — 같은 예외를 임대 시간마다 되풀이하지 않는다. */
  @Test
  void pollThrows_endsFailed_andReleasesLease() throws Exception {
    stubStart();
    doAnswer(
            inv -> {
              throw new IllegalStateException("예상 못 한 오류");
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    GeniaLoginResponse res =
        instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);

    assertThat(res.status()).isEqualTo("FAILED");
    assertThat(res.errorMessage()).isEqualTo(GeniaLoginService.MSG_POLL_ERROR);
    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(row.getPollLeaseToken()).isNull();
    assertThat(row.getVerifierEnc()).isNull();
    assertThat(row.getStateEnc()).isNull();
    // 끝났으니 다른 파드가 다시 폴링하지 않는다.
    assertThat(
            instance(t0.plusSeconds(60))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("FAILED");
    verify(client, times(1)).poll(anyString(), anyString());
  }

  /**
   * 저장 직전 임대 연장은 Gen:iA 응답을 받은 뒤의 시각으로 한다 — 폴링 전 시각으로 연장하면 응답을 기다린 만큼 임대가 짧아져 계정 저장 중에 다른 파드가 이어받을
   * 수 있다. 시계를 폴링 응답 때 옮겨(진행 만료 뒤) 연장한 임대 만료가 옮긴 시각 + 임대인지 본다.
   */
  @Test
  void claimForSave_extendsLeaseFromNow_notPollStart() throws Exception {
    // 진행이 폴링 응답 전에 만료되게(t0+20) 둬 「만료 시각과 지금 중 늦은 쪽」이 지금(응답 받은 시각)이 되게 한다.
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, t0.plusSeconds(20)))
        .when(client)
        .start(anyString());
    MutableClock clock = new MutableClock(t0.plusSeconds(5));
    Instant afterPoll = t0.plusSeconds(25);
    doAnswer(
            inv -> {
              clock.set(afterPoll); // Gen:iA 응답에 20초 걸렸다.
              return success("a@iacloud.kr");
            })
        .when(client)
        .poll(anyString(), anyString());
    GeniaLoginSessionRepository spyRepo =
        org.mockito.Mockito.spy(new GeniaLoginSessionRepository(baseDsl));
    GeniaLoginService svc =
        new GeniaLoginService(
            client,
            accountService,
            spyRepo,
            encryption,
            txManager,
            clock,
            GeniaLoginService.MIN_POLL_LEASE,
            props);
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    assertThat(svc.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("SUCCEEDED");

    verify(spyRepo)
        .claimForSave(
            org.mockito.ArgumentMatchers.eq(id),
            org.mockito.ArgumentMatchers.eq(user),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.eq(afterPoll),
            org.mockito.ArgumentMatchers.eq(afterPoll.plus(GeniaLoginService.MIN_POLL_LEASE)));
    assertThat(accountCount()).isEqualTo(1);
  }

  /**
   * 계정을 저장한 뒤 성공 반영이 임대 토큰 불일치로 0건이면(저장하는 사이 다른 파드가 이어받음) 아직 대기 중인 행에 토큰 없이 성공을 반영한다 — 계정은 저장됐는데
   * 화면은 대기·실패로 남는 불일치를 막는다.
   */
  @Test
  void finishZeroRowsAfterSave_recordsSuccessOnPendingRow() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    GeniaLoginSessionRepository spyRepo =
        org.mockito.Mockito.spy(new GeniaLoginSessionRepository(baseDsl));
    doReturn(false)
        .when(spyRepo)
        .finish(
            anyString(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.eq("SUCCEEDED"),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any());
    GeniaLoginService svc =
        new GeniaLoginService(
            client,
            accountService,
            spyRepo,
            encryption,
            txManager,
            Clock.fixed(t0.plusSeconds(5), ZoneOffset.UTC),
            GeniaLoginService.MIN_POLL_LEASE,
            props);
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    GeniaLoginResponse res = svc.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);

    assertThat(res.status()).isEqualTo("SUCCEEDED");
    assertThat(res.accountId()).isNotNull();
    assertThat(accountCount()).isEqualTo(1);
    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(row.getVerifierEnc()).isNull();
    assertThat(row.getPollLeaseToken()).isNull();
  }

  /**
   * 계정을 저장하는 동안은 폴링 임대(30초)가 지나도 다른 파드가 이어받아 다시 폴링하지 않는다 — 이어받은 파드가 이미 쓴 device code 로 FAILED 를 먼저
   * 내보내면 계정은 저장됐는데 화면은 실패로 멈춘다(WP-1976 리뷰 후속 ①). 임대는 진행 만료 시각 + 폴링 임대까지 늘어난다.
   */
  @Test
  void saveInProgress_blocksTakeoverUntilSessionExpiry() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    CountDownLatch saving = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    GeniaLoginSessionRepository spyRepo =
        org.mockito.Mockito.spy(new GeniaLoginSessionRepository(baseDsl));
    // 계정 저장이 끝나 성공을 반영하기 직전에 멈춰 「저장 중」을 길게 흉내 낸다(SQL 전이라 행 잠금은 쥐지 않는다).
    doAnswer(
            inv -> {
              saving.countDown();
              release.await(10, TimeUnit.SECONDS);
              return inv.callRealMethod();
            })
        .when(spyRepo)
        .finish(
            anyString(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.eq("SUCCEEDED"),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any());
    GeniaLoginService saver =
        new GeniaLoginService(
            client,
            accountService,
            spyRepo,
            encryption,
            txManager,
            Clock.fixed(t0.plusSeconds(5), ZoneOffset.UTC),
            GeniaLoginService.MIN_POLL_LEASE,
            props);
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    CompletableFuture<GeniaLoginResponse> saving1 =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return saver.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(saving.await(10, TimeUnit.SECONDS)).isTrue();
    // 폴링 임대(30초)가 한참 지난 t0+100 — 진행 만료(약 10분 뒤) 전이라 다른 파드는 이어받지 않는다.
    GeniaLoginResponse during =
        instance(t0.plusSeconds(100)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(during.status()).isEqualTo("PENDING");
    verify(client, times(1)).poll(anyString(), anyString());
    release.countDown();

    assertThat(saving1.get(10, TimeUnit.SECONDS).status()).isEqualTo("SUCCEEDED");
    assertThat(accountCount()).isEqualTo(1);
  }

  /** 토큰 없는 성공 반영은 대기 중인 이 사용자의 진행만 바꾼다 — 끝난 결과·남의 진행은 그대로(한 번 내보낸 결과가 바뀌지 않게). */
  @Test
  void finishPendingWithoutLease_onlyPendingRowOfThatUser() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    String pending = instanceA().start(user2, new GeniaLoginStartRequest(null, null)).id();
    String done = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginResponse finished =
        instanceB().status(user, done, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(finished.status()).isEqualTo("SUCCEEDED");

    Boolean overFinished =
        callInTenant(
            1L,
            () ->
                repo.finishPendingWithoutLease(
                    done, user, t0.plusSeconds(9), 999_999L, "x@iacloud.kr", null));
    Boolean otherUser =
        callInTenant(
            1L,
            () ->
                repo.finishPendingWithoutLease(
                    pending, user, t0.plusSeconds(9), 999_999L, "x@iacloud.kr", null));

    assertThat(overFinished).isFalse();
    assertThat(otherUser).isFalse();
    assertThat(
            instance(t0.plusSeconds(10))
                .status(user, done, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .accountId())
        .isEqualTo(finished.accountId());
  }

  /**
   * 폴링 중에 그 파드가 멈추면(응답이 오지 않음) 임대 안에서는 다른 파드가 폴링하지 않고, 임대가 끝나면 다른 파드가 이어받아 폴링한다. 멈췄던 파드가 뒤늦게 돌아와도
   * 임대 토큰이 달라 결과를 덮지 않는다(WP-1976 리뷰 후속 ②).
   */
  @Test
  void podHangsDuringPoll_otherInstanceTakesOverAfterLease() throws Exception {
    stubStart();
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    java.util.concurrent.atomic.AtomicInteger calls =
        new java.util.concurrent.atomic.AtomicInteger();
    doAnswer(
            inv -> {
              if (calls.getAndIncrement() == 0) {
                entered.countDown();
                release.await(10, TimeUnit.SECONDS); // 멈춘 파드
                return new PollResult.Pending();
              }
              return new PollResult.SlowDown();
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginService hung = instanceB(); // t0+5 에 임대(30초)

    CompletableFuture<GeniaLoginResponse> polling =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return hung.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    // 임대 안(t0+20)에서는 다른 파드도 폴링하지 않는다.
    assertThat(
            instance(t0.plusSeconds(20))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("PENDING");
    assertThat(calls.get()).isEqualTo(1);
    // 임대가 끝난 뒤(t0+36) 다른 파드가 이어받아 폴링한다(SlowDown → 간격이 1+5초로 늘어난다).
    assertThat(
            instance(t0.plusSeconds(36))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("PENDING");
    assertThat(calls.get()).isEqualTo(2);
    // 멈췄던 파드가 돌아와도 토큰이 달라 이어받은 쪽이 늘린 간격을 덮지 않는다.
    release.countDown();
    polling.get(10, TimeUnit.SECONDS);
    int interval =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(GENIA_LOGIN_SESSION.INTERVAL_SECONDS)
                    .from(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne(GENIA_LOGIN_SESSION.INTERVAL_SECONDS));
    assertThat(interval).isEqualTo(6);
  }

  /** 창을 닫아 버려진(만료가 지난) 진행의 암호문은 쓸기(만료 + 10분) 전이라도 다음 시작 때 지운다. */
  @Test
  void abandonedSession_secretsClearedOnNextStart() throws Exception {
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, t0.plusSeconds(20)))
        .when(client)
        .start(anyString());
    String abandoned = instanceA().start(user2, new GeniaLoginStartRequest(null, null)).id();

    // 만료(t0+20)와 여유(1분) 뒤, 쓸기(t0+20+10분) 전에 다른 사용자가 시작한다.
    instance(t0.plusSeconds(120)).start(user, new GeniaLoginStartRequest(null, null));

    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(abandoned))
                    .fetchOne());
    assertThat(row).isNotNull();
    assertThat(row.getVerifierEnc()).isNull();
    assertThat(row.getStateEnc()).isNull();
  }

  /** 만료가 지난 지 여유(1분)가 안 됐으면 다른 사용자의 시작이 비밀을 지우지 않는다 — 시계가 조금 늦은 파드가 아직 폴링할 수 있다. */
  @Test
  void justExpiredSession_secretsKeptWithinGrace() throws Exception {
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, t0.plusSeconds(20)))
        .when(client)
        .start(anyString());
    String id = instanceA().start(user2, new GeniaLoginStartRequest(null, null)).id();

    instance(t0.plusSeconds(30)).start(user, new GeniaLoginStartRequest(null, null));

    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(row.getVerifierEnc()).isNotNull();
    assertThat(row.getStateEnc()).isNotNull();
  }

  /** 비밀이 지워진 대기 진행을 폴링하게 되면(시계가 어긋난 파드) 복호화 오류 대신 EXPIRED 로 끝낸다. */
  @Test
  void pollWithClearedSecrets_endsExpired() throws Exception {
    stubStart();
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(GENIA_LOGIN_SESSION)
                .setNull(GENIA_LOGIN_SESSION.VERIFIER_ENC)
                .setNull(GENIA_LOGIN_SESSION.STATE_ENC)
                .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                .execute());

    assertThat(instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("EXPIRED");
    verify(client, times(0)).poll(anyString(), anyString());
  }

  /** 만료가 지났는데 다른 파드의 임대가 살아 있어 EXPIRED 로 끝내지 못해도, 이미 만료된 로그인 링크는 내보내지 않는다. */
  @Test
  void expiredWithLiveLease_hidesAuthorizeUrl() throws Exception {
    doReturn(new LoginStart(AUTHORIZE_URL, STATE, 1, t0.plusSeconds(20)))
        .when(client)
        .start(anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    callInTenant(
        1L,
        () ->
            repo.tryAcquireLease(
                id, java.util.UUID.randomUUID(), t0.plusSeconds(15), t0.plusSeconds(45)));

    GeniaLoginResponse res =
        instance(t0.plusSeconds(25)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);

    assertThat(res.status()).isEqualTo("PENDING");
    assertThat(res.authorizeUrl()).isNull();
  }

  /** 테스트 안에서 옮길 수 있는 시계 — 폴링 응답을 기다린 시간을 흉내 낸다. */
  private static final class MutableClock extends Clock {
    private volatile Instant now;

    MutableClock(Instant start) {
      this.now = start;
    }

    void set(Instant t) {
      this.now = t;
    }

    @Override
    public java.time.ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(java.time.ZoneId zone) {
      return this;
    }

    @Override
    public Instant instant() {
      return now;
    }
  }

  @Test
  void onePerUser_acrossInstances() throws Exception {
    stubStart();
    String first = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    String second = instanceB().start(user, new GeniaLoginStartRequest(null, null)).id();

    assertThat(second).isNotEqualTo(first);
    assertThatThrownBy(
            () -> instanceA().status(user, first, GeniaLoginService.SaveTarget.AGENT_ACCOUNT))
        .isInstanceOf(GeniaLoginNotFoundException.class);
    assertThat(
            instanceA().status(user, second, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("PENDING");
    long rows = callInTenant(1L, () -> baseDsl.fetchCount(GENIA_LOGIN_SESSION));
    assertThat(rows).isEqualTo(1);
  }

  @Test
  void otherUser_404_and_cancelIgnored() throws Exception {
    stubStart();
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    assertThatThrownBy(
            () -> instanceB().status(user2, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT))
        .isInstanceOf(GeniaLoginNotFoundException.class);
    instanceB()
        .cancel(user2, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT); // 남의 진행 취소는 조용히 무시된다.
    assertThat(instanceA().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("PENDING");
  }

  @Test
  void nonDefaultTenant_roundTrip() throws Exception {
    long t2 = ensureFixtureTenant("genia-login-t2");
    tenants.add(t2);
    TestFixtures.ensureActiveMember(baseDsl, user, t2);
    stubStart();
    // 실제 포트를 치지 않도록 폴링은 대기 중으로 스텁한다.
    doReturn(new PollResult.Pending()).when(client).poll(anyString(), anyString());
    TenantContext.set(t2);

    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginResponse r = instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);

    assertThat(r.status()).isEqualTo("PENDING");
    List<Long> rowTenants =
        callInTenant(
            t2,
            () ->
                baseDsl
                    .select(GENIA_LOGIN_SESSION.TENANT_ID)
                    .from(GENIA_LOGIN_SESSION)
                    .fetch(0, Long.class));
    assertThat(rowTenants).containsExactly(t2);
    // 다른 테넌트에서는 보이지 않는다.
    TenantContext.set(1L);
    assertThatThrownBy(
            () -> instanceA().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT))
        .isInstanceOf(GeniaLoginNotFoundException.class);
  }

  @Test
  void secretsEncryptedAndClearedOnFinish() throws Exception {
    stubStart();
    AtomicReference<String> polledVerifier = new AtomicReference<>();
    doAnswer(
            inv -> {
              polledVerifier.set(inv.getArgument(1));
              return success("a@iacloud.kr");
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();

    var pending =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(pending.getStateEnc()).isNotNull().isNotEqualTo(STATE);
    assertThat(encryption.decrypt(pending.getStateEnc())).isEqualTo(STATE);
    assertThat(pending.getVerifierEnc()).isNotNull();

    assertThat(instanceB().status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("SUCCEEDED");

    assertThat(encryption.decrypt(pending.getVerifierEnc())).isEqualTo(polledVerifier.get());
    var done =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(done.getVerifierEnc()).isNull();
    assertThat(done.getStateEnc()).isNull();
  }

  /**
   * 폴링 응답을 받은 뒤 저장 직전에 임대가 끊겨 다른 파드가 임대를 이어받으면, 처음 폴링한 쪽은 계정을 저장하지 않는다(WP-1976) — 이어받은 쪽과 겹쳐 두 번
   * 등록하거나 UI 가 보는 상태와 어긋나는 것을 막는다. 최종 상태는 PENDING(이어받은 쪽이 아직 대기 응답을 받음)이고 계정은 0개다.
   */
  @Test
  void leaseLapsesDuringPoll_staleSaveIsSkipped() throws Exception {
    stubStart();
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    java.util.concurrent.atomic.AtomicInteger calls =
        new java.util.concurrent.atomic.AtomicInteger();
    doAnswer(
            inv -> {
              if (calls.getAndIncrement() == 0) {
                entered.countDown();
                release.await(10, TimeUnit.SECONDS);
                return success("a@iacloud.kr");
              }
              return new PollResult.Pending();
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginService stale = instanceB();

    CompletableFuture<GeniaLoginResponse> polling =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return stale.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    // 임대(약 30초)가 끊긴 시각의 다른 파드가 임대를 이어받아 폴링하고(대기) 임대를 푼다.
    GeniaLoginResponse taken =
        instance(t0.plusSeconds(100)).status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
    assertThat(taken.status()).isEqualTo("PENDING");
    release.countDown();
    polling.get(10, TimeUnit.SECONDS);

    assertThat(accountCount()).isZero();
    assertThat(
            instance(t0.plusSeconds(100))
                .status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT)
                .status())
        .isEqualTo("PENDING");
  }

  /** 폴링 성공을 받은 뒤 저장 직전에(임대 확인 전에) 취소가 커밋되면 계정을 저장하지 않는다. 취소(행 삭제)로 확인한다. */
  @Test
  void cancelCommittedBeforeClaim_doesNotSaveAccount() throws Exception {
    stubStart();
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    doAnswer(
            inv -> {
              entered.countDown();
              release.await(10, TimeUnit.SECONDS);
              return success("a@iacloud.kr");
            })
        .when(client)
        .poll(anyString(), anyString());
    String id = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    GeniaLoginService b = instanceB();

    CompletableFuture<GeniaLoginResponse> polling =
        CompletableFuture.supplyAsync(
            () -> {
              TenantContext.set(1L);
              try {
                return b.status(user, id, GeniaLoginService.SaveTarget.AGENT_ACCOUNT);
              } finally {
                TenantContext.clear();
              }
            });
    assertThat(entered.await(10, TimeUnit.SECONDS)).isTrue();
    new org.springframework.transaction.support.TransactionTemplate(txManager)
        .executeWithoutResult(s -> repo.deleteByLoginId(id, user));
    release.countDown();
    GeniaLoginResponse res = polling.get(10, TimeUnit.SECONDS);

    assertThat(accountCount()).isZero();
    assertThat(res.status()).isEqualTo("FAILED");
  }

  /**
   * 같은 사람의 관리자(AGENT_ACCOUNT) 진행 중에 개인 비서(MY_ASSISTANT) 진행을 시작해도 시작한 대상의 진행만 지워진다 — 유일 제약이 (사용자,
   * 대상) 당 하나라 한쪽 진행이 다른 쪽 시작에 지워지지 않아야 한다(WP-2174).
   */
  @Test
  void startPersonal_keepsAdminSessionOfSameUser() throws Exception {
    stubStart();
    String adminId = instanceA().start(user, new GeniaLoginStartRequest(null, null)).id();
    String myId =
        instanceA()
            .start(
                user,
                new GeniaLoginStartRequest(null, null),
                GeniaLoginService.SaveTarget.MY_ASSISTANT)
            .id();

    assertThat(myId).isNotEqualTo(adminId);
    // 간격(1초) 전이라 폴링 없이 대기 상태만 본다.
    assertThat(
            instance(t0).status(user, adminId, GeniaLoginService.SaveTarget.AGENT_ACCOUNT).status())
        .isEqualTo("PENDING");
    assertThat(instance(t0).status(user, myId, GeniaLoginService.SaveTarget.MY_ASSISTANT).status())
        .isEqualTo("PENDING");
    long rows =
        callInTenant(
            1L,
            () -> baseDsl.fetchCount(GENIA_LOGIN_SESSION, GENIA_LOGIN_SESSION.USER_ID.eq(user)));
    assertThat(rows).isEqualTo(2);
  }

  /**
   * 개인 비서 성공은 계정을 만들지 않고 성공 accessToken 을 암호문으로 세션 행에 남긴다 — 응답에 한 번 실려 간 뒤(다음 조회부터 없다) 행에서는 회수되고,
   * 성공 응답의 expiresAt 은 토큰 만료 시각이다(WP-2174). 토큰 값은 모두 가짜다.
   */
  @Test
  void personalSuccess_storesTokenOnSessionNotAgentAccount() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    GeniaLoginSessionRepository spyRepo =
        org.mockito.Mockito.spy(new GeniaLoginSessionRepository(baseDsl));
    GeniaLoginService svc =
        new GeniaLoginService(
            client,
            accountService,
            spyRepo,
            encryption,
            txManager,
            Clock.fixed(t0.plusSeconds(5), ZoneOffset.UTC),
            GeniaLoginService.MIN_POLL_LEASE,
            props);
    // 시작은 t0 인스턴스(다음 폴링 t0+1)로 하고 조회는 t0+5 인스턴스로 해 폴링이 일어나게 한다(스파이 저장소로 성공 반영을 검증하려면 조회가 svc 여야
    // 한다).
    String id =
        instanceA()
            .start(
                user,
                new GeniaLoginStartRequest(null, null),
                GeniaLoginService.SaveTarget.MY_ASSISTANT)
            .id();

    GeniaLoginResponse res = svc.status(user, id, GeniaLoginService.SaveTarget.MY_ASSISTANT);

    assertThat(res.status()).isEqualTo("SUCCEEDED");
    assertThat(res.accessToken()).isEqualTo("tok-multi");
    // toString 은 토큰 원문을 담지 않는다 — record 자동 toString 은 accessToken 을 평문으로 노출해 로그·예외에 새기 때문이다(WP-2174
    // 리뷰 Important).
    assertThat(res.toString()).doesNotContain("tok-multi");
    assertThat(res.expiresAt()).isEqualTo(TOKEN_EXPIRES);
    assertThat(res.accountId()).isNull();
    assertThat(accountCount()).isZero();

    // 성공 반영: 토큰은 암호문으로 남고(관리자 흐름과 달리 계정 id 는 없다) 행(expires_at)은 진행 만료를 그대로
    // 지킨다 — 토큰 만료는 응답용이라 행에 쓰지 않는다(WP-2174 리뷰 후속).
    org.mockito.ArgumentCaptor<String> tokenEnc = org.mockito.ArgumentCaptor.forClass(String.class);
    verify(spyRepo)
        .finish(
            org.mockito.ArgumentMatchers.eq(id),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.eq("SUCCEEDED"),
            org.mockito.ArgumentMatchers.isNull(),
            org.mockito.ArgumentMatchers.isNull(),
            org.mockito.ArgumentMatchers.eq("a@iacloud.kr"),
            tokenEnc.capture());
    assertThat(tokenEnc.getValue()).isNotEqualTo("tok-multi"); // 평문이 아니라 암호문으로 쓴다
    assertThat(encryption.decrypt(tokenEnc.getValue())).isEqualTo("tok-multi");

    // 응답에 실린 토큰은 회수됐다 — 행의 암호문은 지워지고 이메일·상태만 남는다. 다음 조회부터 토큰은 없다.
    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    assertThat(row.getResultTokenEnc()).isNull();
    assertThat(row.getResultEmail()).isEqualTo("a@iacloud.kr");
    assertThat(row.getStatus()).isEqualTo("SUCCEEDED");
    // 진행 만료는 지켰다 — 토큰 만료(수십 일)로 덮으면 sweep 이 그 시각까지 기다려 회수 못 한 암호문이 남는다.
    assertThat(row.getExpiresAt().toInstant()).isBefore(TOKEN_EXPIRES);
    assertThat(svc.status(user, id, GeniaLoginService.SaveTarget.MY_ASSISTANT).accessToken())
        .isNull();
  }

  /**
   * 폴링이 성공을 받았어도 저장되지 않은 행(다른 파드가 이어받아 임대를 빼앗긴 경우)에는 토큰 만료를 싣지 않는다 — 응답의 expiresAt 은 그 상태에서도 진행
   * 만료여야 같은 필드명의 뜻이 유지된다. 실패(FAILED)·만료(EXPIRED)로 끝난 행도 같은 값이다(WP-2174 리뷰 후속).
   */
  @Test
  void personalSuccessWithoutSave_reportsProgressExpiry() throws Exception {
    stubStart();
    doReturn(success("a@iacloud.kr")).when(client).poll(anyString(), anyString());
    GeniaLoginSessionRepository spyRepo =
        org.mockito.Mockito.spy(new GeniaLoginSessionRepository(baseDsl));
    // 저장 직전 임대 확인이 0건 — 폴링 응답을 받는 사이 다른 파드가 이어받아 계정을 저장하지 못한 경우를 흉내 낸다.
    doReturn(false)
        .when(spyRepo)
        .claimForSave(
            anyString(),
            org.mockito.ArgumentMatchers.anyLong(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any());
    GeniaLoginService svc =
        new GeniaLoginService(
            client,
            accountService,
            spyRepo,
            encryption,
            txManager,
            Clock.fixed(t0.plusSeconds(5), ZoneOffset.UTC),
            GeniaLoginService.MIN_POLL_LEASE,
            props);
    String id =
        instanceA()
            .start(
                user,
                new GeniaLoginStartRequest(null, null),
                GeniaLoginService.SaveTarget.MY_ASSISTANT)
            .id();

    GeniaLoginResponse res = svc.status(user, id, GeniaLoginService.SaveTarget.MY_ASSISTANT);

    assertThat(res.status()).isEqualTo("PENDING");
    assertThat(res.accessToken()).isNull();
    var row =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .selectFrom(GENIA_LOGIN_SESSION)
                    .where(GENIA_LOGIN_SESSION.LOGIN_ID.eq(id))
                    .fetchOne());
    // 진행 만료를 그대로 실었다 — 토큰 만료(TOKEN_EXPIRES, 수십 일 뒤)가 실리면 필드의 뜻이 달라진다.
    assertThat(res.expiresAt()).isEqualTo(row.getExpiresAt().toInstant());
    assertThat(res.expiresAt()).isBefore(TOKEN_EXPIRES);
  }
}
