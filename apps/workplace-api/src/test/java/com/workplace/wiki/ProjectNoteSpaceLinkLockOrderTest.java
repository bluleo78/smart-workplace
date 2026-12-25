package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiProjectSpaceResponse;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiSpaceRepository;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiPageService;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 프로젝트 노트 공간 연결은 노트 공유와 같은 순서(트리 락 → 공간 행)로 잠근다(WP-3458). 거꾸로 공간 행을 쥔 채 트리 락을 기다리면, 트리 락을 쥐고 공간 행을
 * 기다리는 공유와 교착한다. 노트 삭제도 트리 락을 먼저 잡아 연결과 줄 선다(WP-3489). 공간 행을 기다린 뒤에는 대상 공간의 소유자인지 다시 본다(WP-3498).
 */
class ProjectNoteSpaceLinkLockOrderTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;
  @Autowired ProjectNoteSpaceService noteSpaces;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceRepository spaceRepository;
  @Autowired WikiPageService pageService;

  private long owner;

  /** 대상 공간의 다른 소유자 — 연결과 겹쳐 owner 의 역할을 바꾼다. */
  private long coOwner;

  private String key;
  private long projectId;
  private long targetId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    grantUserRole(owner);
    withMembership(owner);
    coOwner = TestFixtures.createHuman(baseDsl);
    grantUserRole(coOwner);
    withMembership(coOwner);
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
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(owner, coOwner)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(owner, coOwner)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(owner, coOwner)).execute();
    TenantContext.clear();
  }

  /** 프로젝트를 만들 때 자동 공간에 생긴 「리포트」 노트 id. */
  private long autoReportId() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.ID)
                .from(WIKI_PAGE)
                .join(WIKI_SPACE)
                .on(WIKI_SPACE.ID.eq(WIKI_PAGE.SPACE_ID))
                .where(WIKI_SPACE.LINKED_PROJECT_ID.eq(projectId))
                .and(WIKI_PAGE.TITLE.eq("리포트"))
                .fetchSingle(WIKI_PAGE.ID));
  }

  /** 지금 프로젝트에 이어진 공간 id. */
  private long linkedSpaceId() {
    return callInTenant(1L, () -> spaceRepository.findIdByLinkedProject(projectId).orElseThrow());
  }

  /** 소유자의 연결 요청을 별도 스레드에서 보낸다. */
  private Future<WikiProjectSpaceResponse> submitLink(ExecutorService pool) {
    return pool.submit(
        () -> {
          TenantContext.set(1L);
          try {
            return noteSpaces.link(owner, key, targetId);
          } finally {
            TenantContext.clear();
          }
        });
  }

  @Test
  void 연결과_겹친_자동_공간_노트_저장은_교착하지_않고_저장된다() throws Exception {
    long reportId = autoReportId();

    // 저장은 자동 공간을 보고 시작하지만, 기다린 뒤에는 옮겨진 대상 공간의 권한으로 저장한다.
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> noteSpaces.link(owner, key, targetId),
            () ->
                pageService.save(owner, reportId, new SavePageRequest("새 리포트", null, null, false)));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    WikiPageDetail after = (WikiPageDetail) result;
    assertThat(after.title()).isEqualTo("새 리포트");
    assertThat(after.spaceId()).isEqualTo(targetId);
  }

  @Test
  void 연결과_겹친_자동_공간_노트_삭제는_교착하지_않는다() throws Exception {
    long reportId = autoReportId();

    // 연결이 「리포트」를 대상 공간으로 옮기고 빈 자동 공간을 지운 채 커밋 전일 때 그 노트를 지운다.
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> noteSpaces.link(owner, key, targetId),
            () -> {
              pageService.delete(owner, reportId);
              return "삭제됨";
            });

    // 교착(org.springframework.dao 계열 예외) 없이 옮겨진 스페이스에서 지워진다.
    assertThat(result).isEqualTo("삭제됨");
    assertThat(callInTenant(1L, () -> baseDsl.fetchCount(WIKI_PAGE, WIKI_PAGE.ID.eq(reportId))))
        .isZero();
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void 대상_공간의_소유자에서_내려오는_커밋과_겹친_연결은_기다린_뒤_거절된다(boolean removed) throws Exception {
    spaceService.addMember(owner, targetId, coOwner, "OWNER");
    long autoId = linkedSpaceId();

    // 연결은 아직 소유자일 때 시작해 공간 행을 기다린다.
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              if (removed) {
                spaceService.removeMember(coOwner, targetId, owner);
              } else {
                spaceService.changeRole(coOwner, targetId, owner, "EDITOR");
              }
            },
            () -> noteSpaces.link(owner, key, targetId));

    assertThat(result)
        .isInstanceOf(removed ? WikiSpaceNotFoundException.class : WikiForbiddenException.class);
    assertThat(linkedSpaceId()).isEqualTo(autoId);
  }

  @Test
  void 연결이_대상_공간의_트리_락을_기다리는_동안_공간_행은_쥐지_않는다() throws Exception {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    // 대상 공간의 노트를 공유하는 중인 요청 — 트리 락을 먼저 쥔다.
    try (Connection sharing = RowLockWaits.holdingWikiSpaceTree(targetId)) {
      Future<WikiProjectSpaceResponse> linking = submitLink(pool);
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

  @Test
  void 연결은_자동_공간_행을_기다리는_동안_노트_행을_쥐지_않는다() throws Exception {
    long reportId = autoReportId();
    long autoId = linkedSpaceId();
    ExecutorService pool = Executors.newSingleThreadExecutor();
    // 자동 공간의 노트를 저장하는 중인 요청 — 공간 행(KEY SHARE)을 먼저 쥔다.
    try (Connection saving =
        RowLockWaits.holdingRow("select id from wiki_space where id = ? for key share", autoId)) {
      Future<WikiProjectSpaceResponse> linking = submitLink(pool);
      RowLockWaits.awaitLockWaiter(linking);

      // 저장의 다음 잠금 — 연결이 노트 행을 쥐고 있으면 서로 기다린다.
      assertThat(
              RowLockWaits.canLock(
                  "select 1 from wiki_page where id = ? for update nowait", reportId))
          .isTrue();
      saving.commit();

      assertThat(linking.get(20, TimeUnit.SECONDS).id()).isEqualTo(targetId);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }
}
