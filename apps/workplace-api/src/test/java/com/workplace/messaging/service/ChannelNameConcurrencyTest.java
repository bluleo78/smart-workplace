package com.workplace.messaging.service;

import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.CHANNEL_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.exception.ChannelNameDuplicatedException;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.IntFunction;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 같은 이름 채널이 동시에 만들어져도 하나만 남는지(WP-2820) — 이름 검사(existsVisibleChannelName)와 저장 사이가 벌어져 있어, 잠금이 없으면 동시
 * 요청이 모두 「없음」으로 읽고 함께 저장했다. 비공개 채널은 DB 인덱스(V191)가 공개 채널만 막아 같은 이름이 여러 개 생겼다. 커밋되는 트랜잭션이 필요해 클래스에
 * {@code @Transactional} 을 쓰지 않는다.
 */
class ChannelNameConcurrencyTest extends IntegrationTestBase {

  @Autowired ChannelService channelService;

  private final List<Long> users = new ArrayList<>();
  private String tag;

  /** 동시 실행 결과 집계 — 성공 수, 이름 중복 거절 수, 그 밖 예외(예상 밖이라 0 이어야 한다). */
  record Outcome(int success, int duplicated, List<Throwable> others) {}

  private long seedUser() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "rnc_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Rnc" + s)
            .set(USER.EMAIL, "rnc_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    TestFixtures.addMember(baseDsl, id, 1L);
    users.add(id);
    return id;
  }

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    tag = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          // 이름 접두사 race-<tag> 로 이 테스트가 만든 채널을 찾아 멤버·채널을 지운다.
          List<Long> ids =
              baseDsl
                  .select(CHANNEL.ID)
                  .from(CHANNEL)
                  .where(CHANNEL.NAME.likeIgnoreCase("%race-" + tag + "%"))
                  .fetch(CHANNEL.ID);
          baseDsl.deleteFrom(CHANNEL_MEMBER).where(CHANNEL_MEMBER.CHANNEL_ID.in(ids)).execute();
          baseDsl.deleteFrom(CHANNEL).where(CHANNEL.ID.in(ids)).execute();
          users.forEach(
              u -> {
                baseDsl.deleteFrom(CHANNEL_MEMBER).where(CHANNEL_MEMBER.USER_ID.eq(u)).execute();
                baseDsl.deleteFrom(USER).where(USER.ID.eq(u)).execute();
              });
        });
    TenantContext.clear();
  }

  /** n 개 스레드가 래치로 동시에 출발해 task(i) 를 실행하고 결과를 센다. 각 스레드에 TenantContext 를 세우고 지운다. */
  private Outcome runConcurrently(int n, IntFunction<Callable<?>> task) throws Exception {
    CountDownLatch start = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(n);
    try {
      List<Future<Throwable>> results = new ArrayList<>();
      for (int i = 0; i < n; i++) {
        Callable<?> c = task.apply(i);
        results.add(
            pool.submit(
                () -> {
                  TenantContext.set(1L);
                  try {
                    start.await(10, TimeUnit.SECONDS);
                    c.call();
                    return null;
                  } catch (Throwable t) {
                    return t;
                  } finally {
                    TenantContext.clear();
                  }
                }));
      }
      start.countDown();
      int success = 0;
      int duplicated = 0;
      List<Throwable> others = new ArrayList<>();
      for (Future<Throwable> f : results) {
        Throwable t = f.get(60, TimeUnit.SECONDS);
        if (t == null) success++;
        else if (t instanceof ChannelNameDuplicatedException) duplicated++;
        else others.add(t);
      }
      return new Outcome(success, duplicated, others);
    } finally {
      pool.shutdownNow();
    }
  }

  /** 활성 CHANNEL 중 다듬은·소문자 이름이 같은 행 수. */
  private int countActive(String lowerTrimmedName) {
    return baseDsl.fetchCount(
        CHANNEL,
        CHANNEL
            .KIND
            .eq("CHANNEL")
            .and(CHANNEL.ARCHIVED_AT.isNull())
            .and(DSL.lower(DSL.trim(CHANNEL.NAME)).eq(lowerTrimmedName)));
  }

  /** 한 사람이 대소문자·공백만 다른 같은 이름의 비공개 채널을 동시에 만들면 하나만 만들어진다. */
  @Test
  void concurrentPrivateCreate_sameName_onlyOneSucceeds() throws Exception {
    long u = seedUser();
    int n = 8;
    Outcome o =
        runConcurrently(
            n,
            i -> {
              String name = i % 2 == 0 ? "Race-" + tag : "  race-" + tag + " ";
              return () -> channelService.create(u, name, "PRIVATE");
            });

    assertThat(o.others()).isEmpty();
    assertThat(o.success()).isEqualTo(1);
    assertThat(o.duplicated()).isEqualTo(n - 1);
    assertThat(countActive("race-" + tag)).isEqualTo(1);
  }

  /** 공개 채널도 DB 인덱스(V191) 오류가 아니라 이름 중복 예외로 거절된다. */
  @Test
  void concurrentPublicCreate_onlyOneSucceeds() throws Exception {
    long u = seedUser();
    int n = 8;
    Outcome o = runConcurrently(n, i -> () -> channelService.create(u, "race-" + tag, "PUBLIC"));

    assertThat(o.others()).isEmpty();
    assertThat(o.success()).isEqualTo(1);
    assertThat(o.duplicated()).isEqualTo(n - 1);
    assertThat(countActive("race-" + tag)).isEqualTo(1);
  }

  /** 이름이 서로 다르면 잠금이 서로 막지 않아 모두 만들어진다. */
  @Test
  void concurrentCreate_distinctNames_allSucceed() throws Exception {
    long u = seedUser();
    int n = 8;
    Outcome o =
        runConcurrently(n, i -> () -> channelService.create(u, "race-" + tag + "-" + i, "PRIVATE"));

    assertThat(o.others()).isEmpty();
    assertThat(o.success()).isEqualTo(n);
    assertThat(o.duplicated()).isZero();
  }

  /**
   * 한 사람이 가진 비공개 채널 둘을 동시에 같은 새 이름으로 바꾸면 하나만 성공한다(WP-2820). 이름 검사와 저장 사이 틈이 좁아 한 번으로는 레이스가 드물게만
   * 재현되므로 매번 새 이름으로 5회 되풀이하고 매 회 단언한다.
   */
  @Test
  void concurrentRename_twoPrivateChannels_sameNewName_onlyOneSucceeds() throws Exception {
    long u = seedUser();
    for (int round = 0; round < 5; round++) {
      long a = channelService.create(u, "race-" + tag + "-a" + round, "PRIVATE").id();
      long b = channelService.create(u, "race-" + tag + "-b" + round, "PRIVATE").id();
      String newName = "race-" + tag + "-new" + round;
      long[] ids = {a, b};

      Outcome o = runConcurrently(2, i -> () -> channelService.rename(u, ids[i], newName));

      assertThat(o.others()).as("round %d", round).isEmpty();
      assertThat(o.success()).as("round %d", round).isEqualTo(1);
      assertThat(o.duplicated()).as("round %d", round).isEqualTo(1);
      assertThat(countActive(newName)).as("round %d", round).isEqualTo(1);
    }
  }
}
