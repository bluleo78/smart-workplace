package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.WikiProjectSpaceResponse;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiSpaceService;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 프로젝트 노트 공간 연결은 노트 공유와 같은 순서(트리 락 → 공간 행)로 잠근다(WP-3458). 거꾸로 공간 행을 쥔 채 트리 락을 기다리면, 트리 락을 쥐고 공간 행을
 * 기다리는 공유와 교착한다.
 */
class ProjectNoteSpaceLinkLockOrderTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;
  @Autowired ProjectNoteSpaceService noteSpaces;
  @Autowired WikiSpaceService spaceService;

  private long owner;
  private String key;
  private long projectId;
  private long targetId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    grantUserRole(owner);
    withMembership(owner);
    key = uniqueProjectKey("L");
    projectId =
        projectService
            .create(owner, new CreateProjectRequest(key, "연결-" + UUID.randomUUID(), null))
            .id();
    targetId = spaceService.createTeamSpace(owner, "대상-" + UUID.randomUUID()).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          // 프로젝트 생성이 만든 노트 공간도 소유자를 참조한다.
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.eq(owner)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(owner)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(owner)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(owner)).execute();
    TenantContext.clear();
  }

  @Test
  void 연결이_대상_공간의_트리_락을_기다리는_동안_공간_행은_쥐지_않는다() throws Exception {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    // 대상 공간의 노트를 공유하는 중인 요청 — 트리 락을 먼저 쥔다.
    try (Connection sharing = RowLockWaits.holdingWikiSpaceTree(targetId)) {
      Future<WikiProjectSpaceResponse> linking =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return noteSpaces.link(owner, key, targetId);
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(linking);

      // 공유의 다음 잠금 — 연결이 공간 행을 쥐고 있으면 NOWAIT 이 바로 실패한다.
      try (PreparedStatement ps =
          sharing.prepareStatement("select id from wiki_space where id = ? for key share nowait")) {
        ps.setLong(1, targetId);
        assertThat(ps.executeQuery().next()).isTrue();
      }
      sharing.commit();

      assertThat(linking.get(20, TimeUnit.SECONDS).id()).isEqualTo(targetId);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }
}
