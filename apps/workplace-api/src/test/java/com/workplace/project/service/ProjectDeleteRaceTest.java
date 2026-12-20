package com.workplace.project.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.UpdateProjectRequest;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 같은 프로젝트를 두 세션이 동시에 지울 때, 잠금을 기다리다 밀린 쪽의 404 가 프로젝트 키 대신 안내 문구를 싣는다(WP-2946).
 *
 * <p>먼저 삭제를 트랜잭션을 연 채(커밋 전) 멈춰 두고 나중 삭제를 보내 결정적으로 만든다. 경합에 진 쪽도 순차 재삭제(checkDeletable)와 같은 숨김 문구여야
 * 사용자가 키가 든 낯선 문장을 보지 않는다.
 */
class ProjectDeleteRaceTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;

  private long owner;
  private String key;
  private Long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    TestFixtures.grantRole(baseDsl, owner, "USER");
    TestFixtures.addMember(baseDsl, owner, 1L);
    key = uniqueProjectKey("D");
    projectId = projectService.create(owner, new CreateProjectRequest(key, "삭제 경합", null)).id();
  }

  @AfterEach
  void cleanup() {
    // 프로젝트에 딸린 행은 프로젝트 삭제에 CASCADE 로 따라 지워진다.
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          // 프로젝트 생성이 만든 노트 공간이 소유자(user) 를 참조하므로 먼저 지운다.
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.eq(owner)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(owner)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(owner)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(owner)).execute();
    TenantContext.clear();
  }

  /**
   * 두 번째 요청을 자기 트랜잭션에서 돌리되, 먼저 그 트랜잭션 커넥션의 pg_backend_pid() 를 알린다(WP-2946). 헬퍼가 DB 전체가 아니라 이 세션의 잠금
   * 대기만 보게 해, 병렬 테스트의 다른 세션 대기에 속아 first 가 일찍 풀리는 일을 막는다. 서비스는 @Transactional 이라 이 트랜잭션에 합류한다.
   */
  private Object inPinnedTx(CompletableFuture<Integer> pid, Runnable body) {
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            st -> {
              pid.complete(baseDsl.fetchSingle("select pg_backend_pid()").get(0, Integer.class));
              body.run();
            });
    return null;
  }

  /** 먼저 삭제가 커밋 전에 행을 쥔 사이 second 를 보내, second 의 결과(값 또는 예외)를 돌려준다. */
  private Object raceAgainstDelete(Runnable second) throws Exception {
    CompletableFuture<Integer> secondPid = new CompletableFuture<>();
    return RowLockWaits.race(
        txManager,
        1L,
        () -> projectService.softDelete(owner, key),
        () -> inPinnedTx(secondPid, second),
        secondPid);
  }

  @Test
  void 동시_삭제에_밀린_쪽은_키_대신_안내_문구로_404() throws Exception {
    Object r = raceAgainstDelete(() -> projectService.softDelete(owner, key));

    assertHidden(r);
    // 이긴 쪽의 삭제는 그대로 완료된다.
    assertThat(
            baseDsl
                .select(PROJECT.DELETED_AT)
                .from(PROJECT)
                .where(PROJECT.ID.eq(projectId))
                .fetchOne(PROJECT.DELETED_AT))
        .isNotNull();
  }

  /**
   * 수정 경로 — 삭제가 커밋 전에 행을 쥔 사이 들어온 수정은 UPDATE 에서 행 잠금을 기다리고, 풀린 뒤 삭제된 행을 못 찾아(0행 갱신 → findById 비어
   * 있음) 같은 안내 문구로 404 를 내야 한다.
   */
  @Test
  void 삭제에_밀린_수정도_키_대신_안내_문구로_404() throws Exception {
    UpdateProjectRequest req =
        new UpdateProjectRequest("새 이름", null, null, null, null, null, null, null);
    Object r = raceAgainstDelete(() -> projectService.update(owner, key, req));

    assertHidden(r);
  }

  /** 결과가 키 없는 안내 문구의 ProjectNotFoundException 인지 확인한다. */
  private void assertHidden(Object r) {
    assertThat(r).isInstanceOf(ProjectNotFoundException.class);
    assertThat(((ProjectNotFoundException) r).getMessage())
        .isEqualTo(ProjectNotFoundException.HIDDEN_MESSAGE)
        .doesNotContain(key);
  }
}
