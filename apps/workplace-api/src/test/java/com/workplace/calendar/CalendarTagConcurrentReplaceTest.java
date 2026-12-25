package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR_EVENT_TAG;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarTagRequest;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.repository.CalendarTagRepository;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.calendar.service.CalendarTagService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 같은 사용자·일정의 앱 태그 집합 교체 둘이 동시에 올 때(WP-2897) — 나중에 잠금을 잡은 쪽의 집합만 남아야 한다. 처음 본 태그(baseTagIds)를 실은
 * 요청끼리는 두 차이가 모두 남아야 한다(WP-3527).
 *
 * <p>{@code replaceAppLinks} 는 「집합에 없는 연결 삭제 → 새 연결 INSERT … ON CONFLICT DO NOTHING」 두 문장이라, 잠금이
 * 없으면 READ COMMITTED 에서 서로의 미커밋 INSERT 를 못 보고 삭제하므로 두 집합의 합집합이 남는다(lost update). 먼저 교체한 쪽이 아직 커밋하지
 * 않은 사이 나중 쪽이 교체를 시도하는 순서를 {@link RowLockWaits#race} 로 고정해 그 틈을 결정적으로 재현한다. 커밋이 필요해 클래스 단위 롤백 트랜잭션을
 * 쓰지 않고 픽스처를 직접 지운다.
 */
class CalendarTagConcurrentReplaceTest extends IntegrationTestBase {

  @Autowired CalendarTagRepository tagRepo;
  @Autowired CalendarTagService tags;
  @Autowired CalendarEventService events;

  private static final OffsetDateTime T0 = OffsetDateTime.parse("2026-07-01T01:00:00Z");

  /** 이 테스트가 커밋해 만든 사용자 — 정리 때 지운다(일정·태그·연결은 FK CASCADE 로 함께 지워진다). */
  private final List<Long> users = new ArrayList<>();

  @AfterEach
  void cleanup() {
    if (users.isEmpty()) return;
    cleanupInTenant(1L, () -> baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute());
  }

  /** 사용자(테넌트 1 구성원)·그 사용자의 일정·태그 3개를 커밋해 만든다. */
  private record Fixture(long userId, long eventId, long tagA, long tagB, long tagC) {}

  private Fixture seed() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long userId =
        withMembership(
            baseDsl
                .insertInto(USER)
                .set(USER.USERNAME, "ctr_" + s)
                .set(USER.PASSWORD, "pw")
                .set(USER.NAME, "ctr " + s)
                .set(USER.EMAIL, "ctr_" + s + "@example.com")
                .set(USER.KIND, "HUMAN")
                .returning(USER.ID)
                .fetchOne()
                .getId());
    users.add(userId);
    long eventId =
        callInTenant(1L, () -> events.create(userId, eventRequest("tag race", null)).id());
    List<Long> tagIds = new ArrayList<>();
    for (String name : List.of("A", "B", "C")) {
      tagIds.add(
          callInTenant(1L, () -> tags.create(userId, new CalendarTagRequest(name, null)).id()));
    }
    return new Fixture(userId, eventId, tagIds.get(0), tagIds.get(1), tagIds.get(2));
  }

  /** 시간·옵션은 고정이고 제목과 태그(null 이면 태그를 건드리지 않음)만 바꾸는 일정 요청. */
  private static CalendarEventRequest eventRequest(String title, List<Long> tagIds) {
    return new CalendarEventRequest(
        title, null, T0, T0.plusHours(1), false, null, null, null, null, List.of(), null, tagIds);
  }

  /** 그 일정에 붙은 APP 연결의 tag_id 집합(커밋된 값). */
  private Set<Long> appTagIds(Fixture f) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(CALENDAR_EVENT_TAG.TAG_ID)
                .from(CALENDAR_EVENT_TAG)
                .where(CALENDAR_EVENT_TAG.EVENT_ID.eq(f.eventId()))
                .and(CALENDAR_EVENT_TAG.SOURCE.eq(CalendarTagRepository.SOURCE_APP))
                .fetchSet(CALENDAR_EVENT_TAG.TAG_ID));
  }

  /**
   * 테넌트 1 트랜잭션에서 body 를 실행하되, 본문 전에 그 tx 커넥션의 pg_backend_pid() 를 pid 로 알린다 — 잠금 대기 관측을 이 요청의 세션으로
   * 좁히려고 쓴다. 서비스의 쓰기 tx 는 바깥 tx 에 합류하므로(REQUIRED) 같은 커넥션·같은 pid 에서 잠금을 기다린다.
   */
  private void inTenantTx(CompletableFuture<Integer> pid, Runnable body) {
    callInTenant(
        1L,
        () -> {
          pid.complete(baseDsl.fetchSingle("select pg_backend_pid()").get(0, Integer.class));
          body.run();
          return null;
        });
  }

  /**
   * 먼저(first) 교체한 쪽이 커밋 전에 멈춘 사이 나중(second) 교체가 first 의 잠금을 기다리는 것을(second 세션 pid 로) 확인한 뒤 first 를
   * 커밋시키고, second 가 예외 없이 끝났음을 단언한다. 잠금이 없으면 second 가 기다리지 않고 끝나므로 이 확인에서 실패한다.
   */
  private void raceReplace(Fixture f, List<Long> first, List<Long> second) throws Exception {
    race(
        () -> tagRepo.replaceAppLinks(f.userId(), f.eventId(), first),
        () -> tagRepo.replaceAppLinks(f.userId(), f.eventId(), second));
  }

  /** first 를 커밋 전에 멈춰 두고 second 가 그 잠금을 기다리는지 확인한 뒤 차례로 끝낸다. */
  private void race(Runnable first, Runnable second) throws Exception {
    CompletableFuture<Integer> secondPid = new CompletableFuture<>();
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            first,
            () -> {
              inTenantTx(secondPid, second);
              return null;
            },
            secondPid);
    assertThat(result).as("나중 교체는 예외 없이 끝나야 한다").isNull();
  }

  /** 먼저 {tagA}, 나중 {tagB} — 나중 요청이 이겨 {tagB} 만 남아야 한다(잠금 없으면 합집합 {tagA,tagB}). */
  @Test
  void concurrentReplace_lastWriterWins() throws Exception {
    Fixture f = seed();
    raceReplace(f, List.of(f.tagA()), List.of(f.tagB()));
    assertThat(appTagIds(f)).containsExactlyInAnyOrder(f.tagB());
  }

  /** 겹치는 집합 — 먼저 {tagA,tagB}, 나중 {tagB,tagC} → {tagB,tagC} (잠금 없으면 합집합 {tagA,tagB,tagC}). */
  @Test
  void concurrentReplace_overlappingSets() throws Exception {
    Fixture f = seed();
    raceReplace(f, List.of(f.tagA(), f.tagB()), List.of(f.tagB(), f.tagC()));
    assertThat(appTagIds(f)).containsExactlyInAnyOrder(f.tagB(), f.tagC());
  }

  /**
   * 처음 본 태그가 빈 두 저장 []→[A], []→[B] 가 겹치면 {A,B} 가 남는다(WP-3527) — 지금 태그를 읽기 전에 잠그지 않으면 나중 쪽이 빈 집합에
   * 병합해 A 를 지운다.
   */
  @Test
  void concurrentMergeFromSameBase_keepsBothAdditions() throws Exception {
    Fixture f = seed();
    race(
        () -> tags.setEventTags(f.userId(), f.eventId(), List.of(f.tagA()), List.of()),
        () -> tags.setEventTags(f.userId(), f.eventId(), List.of(f.tagB()), List.of()));
    assertThat(appTagIds(f)).containsExactlyInAnyOrder(f.tagA(), f.tagB());
  }

  /**
   * 일정 전체 저장(tagIds 실림)과 태그만 바꾸는 요청이 겹쳐도 교착하지 않는다(WP-2897) — 잠금 순서는 advisory → 일정 행으로 같아야 한다.
   *
   * <p>수정 전 코드는 일정 저장이 행을 FOR UPDATE 로 먼저 잠그고 나중에 advisory 락을 얻으려 했고, 태그 교체는 advisory 락을 쥔 채 INSERT
   * 의 FK(FOR KEY SHARE)로 일정 행을 기다려 역순 교착(40P01)이 났다. 이를 결정적으로 재현하려고 풀 밖 커넥션의 트랜잭션 B 가 일정 행을 먼저 잠가
   * 둔다: 일정 저장 T1(실제 {@code events.update})이 행 잠금에서 멈춘 것을(T1 세션 pid 로) 확인한 뒤 태그 교체 T2(실제 {@code
   * setEventTags})를 시작하고 둘 다 멈춘 것을(각자 pid 로) 확인한 다음 B 를 푼다. 수정 전에는 T1 이 행 잠금을 얻은 뒤 T2 가 쥔 advisory
   * 락을, T2 는 T1 의 행 잠금을 서로 기다려 교착한다. 수정 뒤에는 T1 이 행을 기다리기 전에 advisory 락을 이미 쥐므로 T2 는 advisory 락에서 T1
   * 을 기다리고, 둘 다 차례로 끝나 나중 요청(T2)의 집합이 남는다. 모든 대기에 시간 제한을 둔다.
   */
  @Test
  void wholeEventSaveAndTagReplace_doNotDeadlock() throws Exception {
    Fixture f = seed();
    // 테스트 풀(최대 2)은 T1·T2 가 써야 하므로 막는 tx 는 풀 밖 커넥션으로 일정 행을 쥔다.
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try (Connection blocker = RowLockWaits.ownerConnection()) {
      // B — 일정 행을 FOR UPDATE 로 잠가 쥔다(다른 저장이 행 잠금을 쥔 상황).
      blocker.setAutoCommit(false);
      try (PreparedStatement ps =
          blocker.prepareStatement("select id from calendar_event where id = ? for update")) {
        ps.setLong(1, f.eventId());
        assertThat(ps.executeQuery().next()).isTrue();
      }

      // T1 — 태그 {A} 를 실은 일정 전체 저장. 행 잠금(B)에서 멈춘다.
      CompletableFuture<Integer> t1Pid = new CompletableFuture<>();
      Future<?> t1 =
          pool.submit(
              () ->
                  inTenantTx(
                      t1Pid,
                      () ->
                          events.update(
                              f.userId(),
                              f.eventId(),
                              eventRequest("tag race edited", List.of(f.tagA())),
                              EditScope.ALL,
                              null)));
      RowLockWaits.awaitLockWaiter(t1Pid, t1);

      // T2 — 태그 {B} 만 바꾸는 요청. 수정 전엔 advisory 락을 얻고 일정 행(FK)에서, 수정 뒤엔 advisory 락에서 멈춘다.
      CompletableFuture<Integer> t2Pid = new CompletableFuture<>();
      Future<?> t2 =
          pool.submit(
              () ->
                  inTenantTx(
                      t2Pid, () -> tags.setEventTags(f.userId(), f.eventId(), List.of(f.tagB()))));
      RowLockWaits.awaitLockWaiter(t2Pid, t2);

      // 행을 풀면 둘이 서로 기다리는 구조(수정 전)면 여기서 교착이 감지돼 한쪽이 예외로 끝난다.
      blocker.commit();
      t1.get(20, TimeUnit.SECONDS);
      t2.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
    // T1 이 먼저 advisory 락을 잡았고 T2 가 나중이므로 마지막 요청 T2 의 집합만 남는다.
    assertThat(appTagIds(f)).containsExactlyInAnyOrder(f.tagB());
  }
}
