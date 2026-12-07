package com.workplace.cycle.service;

import static com.workplace.jooq.Tables.CYCLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.dto.CycleCompleteRequest;
import com.workplace.cycle.dto.CycleCompleteRequest.Destination;
import com.workplace.cycle.dto.CycleResponse;
import com.workplace.cycle.repository.CycleRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사이클 완료 처리 시각 completed_at(WP-2503) 통합 테스트.
 *
 * <p>완료로 바뀔 때 채워지고, 다른 상태로 되돌리면 비워지며, 완료 상태로 다시 저장해도 처음 시각이 유지되는지, 마이그레이션이 옛 완료 사이클을 채우지 않는지 본다.
 */
@Transactional
class CycleCompletedAtTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired CycleService cycleService;
  @Autowired CycleRepository cycleRepository;
  @Autowired ProjectService projectService;

  private static final LocalDate D1 = LocalDate.of(2026, 6, 1);
  private static final LocalDate D14 = LocalDate.of(2026, 6, 14);

  /** complete() 로 완료하면 응답과 다시 읽은 값 모두 지금 근처의 completedAt 이 있다. */
  @Test
  void complete_sets_completed_at() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);
    var active = create(owner, p, "CA-1", "ACTIVE");

    var resp =
        cycleService.complete(
            owner,
            p.key(),
            active.id(),
            new CycleCompleteRequest(Destination.NONE, null, null, null, null, null));

    assertNearNow(resp.completedCycle().completedAt());
    assertNearNow(cycleRepository.findById(active.id()).orElseThrow().completedAt());
  }

  /** 수정으로 COMPLETED 가 되면 채워지고, 다시 ACTIVE 로 되돌리면 비워진다. */
  @Test
  void update_to_completed_sets_and_back_clears() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);
    var planned = create(owner, p, "CA-2", "PLANNED");
    assertThat(planned.completedAt()).isNull();

    var done = update(owner, p, planned.id(), "CA-2", "COMPLETED");
    assertNearNow(done.completedAt());

    var back = update(owner, p, planned.id(), "CA-2", "ACTIVE");
    assertThat(back.completedAt()).isNull();
  }

  /** 완료 사이클을 이름만 바꿔 다시 저장해도 completedAt 은 처음 값 그대로다. */
  @Test
  void resave_completed_keeps_completed_at() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);
    var done = create(owner, p, "CA-3", "COMPLETED");
    Instant first = done.completedAt();
    assertThat(first).isNotNull();

    var renamed = update(owner, p, done.id(), "CA-3-renamed", "COMPLETED");

    assertThat(renamed.name()).isEqualTo("CA-3-renamed");
    assertThat(renamed.completedAt()).isEqualTo(first);
  }

  /** COMPLETED 로 만들면 채워지고, PLANNED 로 만들면 null. */
  @Test
  void create_completed_sets_completed_at() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);

    assertNearNow(create(owner, p, "CA-4a", "COMPLETED").completedAt());
    assertThat(create(owner, p, "CA-4b", "PLANNED").completedAt()).isNull();
  }

  /** 마이그레이션은 옛 완료 사이클의 completed_at 을 채우지 않는다 — 비운 완료 사이클은 null 로 읽힌다. */
  @Test
  void legacy_completed_row_stays_null() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);
    var done = create(owner, p, "CA-5", "COMPLETED");

    dsl.update(CYCLE)
        .set(CYCLE.COMPLETED_AT, (OffsetDateTime) null)
        .where(CYCLE.ID.eq(done.id()))
        .execute();

    assertThat(cycleRepository.findById(done.id()).orElseThrow().completedAt()).isNull();
  }

  /** 옛 완료 사이클(completed_at NULL)을 이름만 고쳐 다시 저장해도 completed_at 은 채워지지 않는다(전이 때만 채움). */
  @Test
  void resave_legacy_completed_keeps_null() {
    Long owner = createUser();
    ProjectResponse p = newProject(owner);
    var done = create(owner, p, "CA-6", "COMPLETED");
    dsl.update(CYCLE)
        .set(CYCLE.COMPLETED_AT, (OffsetDateTime) null)
        .where(CYCLE.ID.eq(done.id()))
        .execute();

    var renamed = update(owner, p, done.id(), "CA-6-renamed", "COMPLETED");

    assertThat(renamed.name()).isEqualTo("CA-6-renamed");
    assertThat(renamed.completedAt()).isNull();
    assertThat(cycleRepository.findById(done.id()).orElseThrow().completedAt()).isNull();
  }

  private static void assertNearNow(Instant t) {
    assertThat(t).isNotNull();
    assertThat(Duration.between(t, Instant.now()).abs()).isLessThan(Duration.ofMinutes(1));
  }

  private CycleResponse create(Long owner, ProjectResponse p, String name, String status) {
    return cycleService.create(owner, p.key(), new CreateCycleRequest(name, null, D1, D14, status));
  }

  private CycleResponse update(Long owner, ProjectResponse p, Long id, String name, String status) {
    return cycleService.update(
        owner, p.key(), id, new CreateCycleRequest(name, null, D1, D14, status));
  }

  private Long createUser() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, id, "USER");
    return TestFixtures.activeMemberOfCurrentTenant(dsl, id);
  }

  private ProjectResponse newProject(Long ownerId) {
    String key = uniqueProjectKey("CA");
    return projectService.create(ownerId, new CreateProjectRequest(key, "P-" + key, "x"));
  }
}
